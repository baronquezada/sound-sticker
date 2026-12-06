import express from 'express';
import cors from 'cors';
import PQueue from 'p-queue';
import rateLimit from 'express-rate-limit';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from 'ffmpeg-static';
import makeWASocket, {
  useMultiFileAuthState,
  prepareWAMessageMedia,
  generateMessageID,
  proto,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { execFile } from 'child_process';
import { promisify } from 'util';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';

const execFileAsync = promisify(execFile);
ffmpeg.setFfmpegPath(ffmpegPath);

const app = express();
const queue = new PQueue({ concurrency: 2 });

app.use(cors());
app.use(express.json());
app.use('/temp-videos', express.static('uploads'));

// Límite anti-spam: 15 stickers cada 15 min por IP
app.use(
  '/api/sound-sticker',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: { error: 'Límite alcanzado. Espera 15 minutos.' },
  })
);

let sock;
let isConnected = false;

async function iniciarWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState('sesion_whatsapp');
  sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: true,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection }) => {
    if (connection === 'open') {
      isConnected = true;
      console.log('✅ WhatsApp conectado y listo.');
    } else if (connection === 'close') {
      isConnected = false;
      iniciarWhatsApp();
    }
  });

  sock.ev.on('messages.update', (updates) => {
    for (const { key, update } of updates) {
      console.log('📩 ACK de WhatsApp:', { id: key.id, destino: key.remoteJid, status: update.status });
    }
  });
}

// Utilidades Protobuf
function encodeVarint(v) {
  const out = [];
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

function encodeBytes(field, buf) {
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(buf.length), buf]);
}

// Conversor WebP (Animado máx 5s o Estático 1 frame)
const convertirWebpRecortado = (input, output, { startTime, frameTime, duration, crop, modo }) =>
  new Promise((res, rej) => {
    const cmd = ffmpeg(input);

    if (modo === 'estatico') {
      const vf = `crop=${Math.round(crop.width)}:${Math.round(crop.height)}:${Math.round(crop.x)}:${Math.round(crop.y)},scale=512:512`;
      cmd
        .setStartTime(frameTime ?? startTime)
        .outputOptions(['-vframes', '1', '-vcodec', 'libwebp', '-vf', vf, '-lossless', '0', '-q:v', '80']);
    } else {
      const vf = `fps=15,crop=${Math.round(crop.width)}:${Math.round(crop.height)}:${Math.round(crop.x)}:${Math.round(crop.y)},scale=512:512`;
      cmd
        .setStartTime(startTime)
        .setDuration(Math.min(duration, 5))
        .outputOptions([
          '-vcodec', 'libwebp',
          '-vf', vf,
          '-lossless', '0',
          '-compression_level', '4',
          '-q:v', '45',
          '-loop', '0',
          '-an',
          '-vsync', '0',
        ]);
    }

    cmd.save(output).on('end', res).on('error', rej);
  });

// Conversor Audio OGG Opus (48kHz mono nativo de WhatsApp)
const convertirOggRecortado = (input, output, { startTime, duration }) =>
  new Promise((res, rej) => {
    ffmpeg(input)
      .setStartTime(startTime)
      .setDuration(Math.min(duration, 10))
      .outputOptions([
        '-vn',
        '-c:a', 'libopus',
        '-b:a', '48k',
        '-ar', '48000',
        '-ac', '1',
        '-application', 'audio',
      ])
      .save(output)
      .on('end', res)
      .on('error', rej);
  });

// 1. Descargar vista previa de TikTok
app.post('/api/tiktok/preview', async (req, res) => {
  const { url } = req.body;
  if (!url || !url.includes('tiktok.com')) {
    return res.status(400).json({ error: 'Ingresa una URL válida de TikTok.' });
  }

  const videoId = crypto.randomUUID();
  const outputPath = path.resolve('uploads', `${videoId}.mp4`);

  try {
    await execFileAsync('yt-dlp', [
      '-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
      '--merge-output-format', 'mp4',
      '--max-filesize', '25M',
      '-o', outputPath,
      url,
    ]);

    setTimeout(() => {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    }, 15 * 60 * 1000);

    res.json({ ok: true, videoId, previewUrl: `/temp-videos/${videoId}.mp4` });
  } catch (err) {
    res.status(500).json({ error: 'No se pudo obtener el video de TikTok.', detalle: err.message });
  }
});

// 2. Generar y enviar Sound Sticker
app.post('/api/sound-sticker', async (req, res) => {
  if (!isConnected) {
    return res.status(503).json({ error: 'WhatsApp desconectado. Escanea el QR.' });
  }

  const { numero, videoId, startTime = 0, frameTime = 0, duration = 5, crop, modo = 'animado' } = req.body;
  const inputPath = path.resolve('uploads', `${path.basename(videoId)}.mp4`);

  if (!numero || !videoId || !fs.existsSync(inputPath) || !crop) {
    return res.status(400).json({ error: 'Datos incompletos o el video expiró.' });
  }

  // Normalizar número de México (521 -> 52) y validar JID real con WhatsApp
  let num = numero.replace(/\D/g, '');
  if (num.startsWith('521') && num.length === 13) {
    num = '52' + num.slice(3);
  }

  const [infoWa] = await sock.onWhatsApp(num);
  if (!infoWa?.exists) {
    return res.status(404).json({ error: 'Número no registrado en WhatsApp.' });
  }

  const jid = infoWa.lid || infoWa.jid;
  const maxDuracion = modo === 'estatico' ? 10 : 5;
  const duracionFinal = Math.min(Number(duration), maxDuracion);

  const webpPath = `${inputPath}.webp`;
  const oggPath = `${inputPath}.ogg`;

  try {
    const messageId = await queue.add(async () => {
      // 1. Convertir video/imagen a WebP y audio a OGG Opus
      await Promise.all([
        convertirWebpRecortado(inputPath, webpPath, { startTime, frameTime, duration: duracionFinal, crop, modo }),
        convertirOggRecortado(inputPath, oggPath, { startTime, duration: duracionFinal }),
      ]);

      // 2. Subir ambos medios encriptados
      const [stickerMedia, audioMedia] = await Promise.all([
        prepareWAMessageMedia({ sticker: fs.readFileSync(webpPath) }, { upload: sock.waUploadToServer }),
        prepareWAMessageMedia(
          {
            audio: fs.readFileSync(oggPath),
            mimetype: 'audio/ogg; codecs=opus',
            ptt: false,
            seconds: Math.max(1, Math.round(duracionFinal)),
          },
          { upload: sock.waUploadToServer }
        ),
      ]);

      // 3. Configurar propiedades exactas para Favoritos, Reenvío y Audio
      stickerMedia.stickerMessage.isAnimated = modo === 'animado';
      stickerMedia.stickerMessage.mimetype = 'image/webp';
      stickerMedia.stickerMessage.stickerSentTs = Date.now();

      audioMedia.audioMessage.seconds = Math.max(1, Math.round(duracionFinal));
      audioMedia.audioMessage.ptt = false;
      audioMedia.audioMessage.mimetype = 'audio/ogg; codecs=opus';
      delete audioMedia.audioMessage.waveform;

      // 4. Construir bloque de integridad interno (campo 17 -> 66) con fileSha256
      const buildMediaIntegrityTail = (fileSha256) => {
        const innerHash = Buffer.concat([Buffer.from([0x08, 0x01, 0x12, 0x20]), Buffer.from(fileSha256)]);
        const field66 = encodeBytes(66, innerHash);
        return encodeBytes(17, field66);
      };

      const stickerIntegrity = buildMediaIntegrityTail(stickerMedia.stickerMessage.fileSha256);
      const audioIntegrity = buildMediaIntegrityTail(audioMedia.audioMessage.fileSha256);

      const stickerBytes = Buffer.concat([
        Buffer.from(proto.Message.StickerMessage.encode(stickerMedia.stickerMessage).finish()),
        stickerIntegrity,
      ]);

      const audioBytes = Buffer.concat([
        Buffer.from(proto.Message.AudioMessage.encode(audioMedia.audioMessage).finish()),
        audioIntegrity,
      ]);

      // 5. Campos extra del Sound Sticker real (19..24=0, 25="🔊", 26=AudioMessage)
      const extraStickerFields = Buffer.from([
        0x98, 0x01, 0x00,
        0xa0, 0x01, 0x00,
        0xa8, 0x01, 0x00,
        0xc0, 0x01, 0x00,
        0xca, 0x01, 0x04, 0xf0, 0x9f, 0x94, 0x8a,
      ]);

      const field26Audio = encodeBytes(26, audioBytes);
      const extendedSticker = Buffer.concat([stickerBytes, extraStickerFields, field26Audio]);

      // 6. Envolver en campo 134 -> 1 -> 26 + messageContextInfo (campo 35)
      const innerWrapper = encodeBytes(1, encodeBytes(26, extendedSticker));
      const field134 = encodeBytes(134, innerWrapper);

      const msgSecret = crypto.randomBytes(32);
      const ctxBytes = proto.MessageContextInfo.encode({ messageSecret: msgSecret }).finish();
      const field35 = encodeBytes(35, Buffer.from(ctxBytes));

      const wrapper134 = Buffer.concat([field35, field134]);

      // 7. Inyectar bytes intactos en el BinaryWriter de protobufjs
      const id = generateMessageID();
      const originalEncode = proto.Message.encode;

      proto.Message.encode = function (msg, writer) {
        if (msg?._soundStickerPayload) {
          const w = writer || originalEncode.call(this, {});
          const buf = Buffer.from(msg._soundStickerPayload);
          w._push(
            function (val, b, pos) {
              val.copy(b, pos);
            },
            buf.length,
            buf
          );
          return w;
        }
        return originalEncode.call(this, msg, writer);
      };

      try {
        await sock.relayMessage(jid, { _soundStickerPayload: wrapper134 }, { messageId: id });
      } finally {
        proto.Message.encode = originalEncode;
      }

      return id;
    });

    res.json({ ok: true, messageId, mensaje: 'Sound Sticker enviado' });
  } catch (err) {
    console.error('❌ Error al procesar sticker:', err);

  console.error('❌ ERROR DETALLADO:', err);
  console.log('❌ ERROR DETALLADO (stack):', err.stack);
  console.log('❌ ERROR DETALLADO (name):', err.name);
  console.log('❌ ERROR DETALLADO (message):', err.message);
  res.status(500).json({ error: 'Error al procesar el sticker', detalle: err.message });
}finally {
    [webpPath, oggPath].forEach((f) => fs.existsSync(f) && fs.unlinkSync(f));
  }
});

iniciarWhatsApp().then(() => {
  app.listen(3000, () => console.log('🚀 Backend listo en http://localhost:3000'));
});
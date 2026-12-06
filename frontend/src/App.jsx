import { useState, useRef } from 'react';
import Cropper from 'react-easy-crop';

export default function App() {
  const [tiktokUrl, setTiktokUrl] = useState('');
  const [loadingVideo, setLoadingVideo] = useState(false);
  const [videoData, setVideoData] = useState(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null);
  const [modo, setModo] = useState('animado');
  const [videoDuration, setVideoDuration] = useState(10);
  const [startTime, setStartTime] = useState(0);
  const [frameTime, setFrameTime] = useState(0);
  const [clipLength, setClipLength] = useState(5);
  const [numero, setNumero] = useState('');
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');
  const videoRef = useRef(null);
  const audioPreviewRef = useRef(null);

  const handleFetchTikTok = async (e) => {
    e.preventDefault();
    if (!tiktokUrl) return;
    setLoadingVideo(true);
    setStatus('');
    setVideoData(null);
    try {
      const res = await fetch('/api/tiktok/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: tiktokUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setVideoData(data);
    } catch (err) {
      setStatus(err.message);
    } finally {
      setLoadingVideo(false);
    }
  };

  const handleTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (modo === 'estatico') {
      vid.pause();
      vid.currentTime = frameTime;
      return;
    }
    if (vid.currentTime < startTime || vid.currentTime >= startTime + clipLength) {
      vid.currentTime = startTime;
    }
  };

  const cambiarModo = (nuevoModo) => {
    setModo(nuevoModo);
    if (nuevoModo === 'estatico') {
      setClipLength(Math.min(10, videoDuration));
      setFrameTime(startTime);
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.currentTime = startTime;
      }
    } else {
      setClipLength(Math.min(5, videoDuration));
      if (videoRef.current) videoRef.current.play();
    }
  };

  const probarAudioEstatico = () => {
    const audioEl = audioPreviewRef.current;
    if (!audioEl) return;
    audioEl.currentTime = startTime;
    audioEl.play();
    setTimeout(() => audioEl.pause(), clipLength * 1000);
  };

  const handleCreateSticker = async () => {
    if (!numero || !videoData || !croppedAreaPixels) return;
    setSending(true);
    setStatus('Creando y enviando Sound Sticker...');
    try {
      const res = await fetch('/api/sound-sticker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          numero,
          videoId: videoData.videoId,
          modo,
          frameTime,
          startTime,
          duration: clipLength,
          crop: croppedAreaPixels,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setStatus('¡Listo! Revisa tu WhatsApp y guárdalo en favoritos.');
    } catch (err) {
      setStatus(err.message);
    } finally {
      setSending(false);
    }
  };

  const btnStyle = (activo) => ({
    flex: 1,
    padding: 10,
    borderRadius: 8,
    border: 'none',
    fontWeight: 'bold',
    cursor: 'pointer',
    background: activo ? '#075E54' : '#e0e0e0',
    color: activo ? '#fff' : '#333',
  });

  return (
    <div style={{ maxWidth: 440, margin: '24px auto', padding: 20, fontFamily: 'system-ui' }}>
      <h2 style={{ color: '#075E54', marginBottom: 12 }}>TikTok a Sound Sticker</h2>
      <form onSubmit={handleFetchTikTok} style={{ display: 'flex', gap: 8 }}>
        <input
          type="url"
          placeholder="Pega el enlace de TikTok..."
          value={tiktokUrl}
          onChange={(e) => setTiktokUrl(e.target.value)}
          required
          style={{ flex: 1, padding: 10, borderRadius: 8, border: '1px solid #ccc' }}
        />
        <button
          type="submit"
          disabled={loadingVideo}
          style={{ padding: '10px 16px', background: '#000', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}
        >
          {loadingVideo ? 'Cargando...' : 'Cargar'}
        </button>
      </form>

      {videoData && (
        <div style={{ marginTop: 20 }}>
          <div style={{ position: 'relative', width: '100%', height: 320, background: '#111', borderRadius: 12, overflow: 'hidden' }}>
            <Cropper
              video={videoData.previewUrl}
              crop={crop}
              zoom={zoom}
              aspect={1}
              onCropChange={setCrop}
              onZoomChange={setZoom}
              onCropComplete={(_, pixels) => setCroppedAreaPixels(pixels)}
              mediaProps={{
                ref: videoRef,
                autoPlay: true,
                loop: true,
                playsInline: true,
                onLoadedMetadata: (e) => setVideoDuration(Math.floor(e.target.duration)),
                onTimeUpdate: handleTimeUpdate,
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" onClick={() => cambiarModo('animado')} style={btnStyle(modo === 'animado')}>
              Animado (5s)
            </button>
            <button type="button" onClick={() => cambiarModo('estatico')} style={btnStyle(modo === 'estatico')}>
              Imagen fija + Audio (10s)
            </button>
          </div>

          <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <label>
              Zoom: <strong>{zoom.toFixed(1)}x</strong>
              <input type="range" min={1} max={3} step={0.1} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={{ width: '100%' }} />
            </label>

            {modo === 'estatico' && (
              <label>
                Fotograma congelado: <strong>{frameTime}s</strong>
                <input
                  type="range"
                  min={0}
                  max={videoDuration}
                  step={0.1}
                  value={frameTime}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setFrameTime(v);
                    if (videoRef.current) {
                      videoRef.current.pause();
                      videoRef.current.currentTime = v;
                    }
                  }}
                  style={{ width: '100%' }}
                />
              </label>
            )}

            <label>
              Inicio audio: <strong>{startTime}s</strong> (Duración: <strong>{clipLength}s</strong>)
              <input
                type="range"
                min={0}
                max={Math.max(0, videoDuration - clipLength)}
                step={0.5}
                value={startTime}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setStartTime(v);
                  if (modo === 'animado' && videoRef.current) videoRef.current.currentTime = v;
                }}
                style={{ width: '100%' }}
              />
            </label>

            {modo === 'estatico' && (
              <>
                <label>
                  Duración audio: <strong>{clipLength}s</strong>
                  <input
                    type="range"
                    min={1}
                    max={Math.min(10, videoDuration - startTime)}
                    step={0.5}
                    value={clipLength}
                    onChange={(e) => setClipLength(Number(e.target.value))}
                    style={{ width: '100%' }}
                  />
                </label>
                <button
                  type="button"
                  onClick={probarAudioEstatico}
                  style={{ padding: 8, background: '#128C7E', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                >
                  Escuchar audio ({clipLength}s)
                </button>
                <video ref={audioPreviewRef} src={videoData.previewUrl} style={{ display: 'none' }} />
              </>
            )}
          </div>

          <div style={{ marginTop: 16 }}>
            <input
              type="tel"
              placeholder="Tu WhatsApp (Ej. 5213312345678)"
              value={numero}
              onChange={(e) => setNumero(e.target.value)}
              style={{ width: '100%', boxSizing: 'border-box', padding: 10, borderRadius: 8, border: '1px solid #ccc', marginBottom: 10 }}
            />
            <button
              type="button"
              onClick={handleCreateSticker}
              disabled={sending}
              style={{ width: '100%', padding: 14, background: '#25D366', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 'bold', cursor: 'pointer' }}
            >
              {sending ? 'Enviando...' : 'Enviar Sound Sticker a WhatsApp'}
            </button>
          </div>
        </div>
      )}

      {status && <p style={{ marginTop: 14, fontWeight: 500, color: '#075E54' }}>{status}</p>}
    </div>
  );
}
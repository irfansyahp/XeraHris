// Shared face verification loader — dipakai web (/hris) DAN Android (/android).
// Semua komputasi jalan di perangkat (face-api.js + model lokal di /assets);
// yang dikirim ke server hanya verdict + foto selfie seperti biasa.
// API: FaceVerify.loadFaceModels(), FaceVerify.verifyFaceImage(dataURL),
// FaceVerify.matchDescriptor(desc, ref, threshold).
(function () {
  if (window.FaceVerify) return;
  const MODEL_URL = '/assets/face-models';
  const SCRIPT_URL = '/assets/face-api.min.js';
  let loadPromise = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Gagal memuat ' + src));
      document.head.appendChild(s);
    });
  }

  async function loadFaceModels() {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      if (!window.faceapi) await loadScript(SCRIPT_URL);
      const fa = window.faceapi;
      if (!fa) throw new Error('face-api tidak tersedia setelah memuat bundle.');
      if (!fa.nets.tinyFaceDetector.isLoaded) await fa.nets.tinyFaceDetector.loadFromUri(MODEL_URL);
      if (!fa.nets.faceLandmark68Net.isLoaded) await fa.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
      if (!fa.nets.faceRecognitionNet.isLoaded) await fa.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
      return fa;
    })();
    return loadPromise;
  }

  function imageFromDataURL(dataURL) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Foto tidak bisa dibaca.'));
      img.src = dataURL;
    });
  }

  // Hasil: { faceDetected, faceCount, descriptor (Array 128 | null), multiple, error }
  async function verifyFaceImage(dataURL) {
    try {
      const fa = await loadFaceModels();
      const img = await imageFromDataURL(dataURL);
      const det = await fa.detectAllFaces(img, new fa.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
        .withFaceLandmarks()
        .withFaceDescriptors();
      if (!det.length) return { faceDetected: false, faceCount: 0, descriptor: null };
      if (det.length > 1) return { faceDetected: true, faceCount: det.length, descriptor: null, multiple: true };
      return { faceDetected: true, faceCount: 1, descriptor: Array.from(det[0].descriptor) };
    } catch (e) {
      return { faceDetected: false, faceCount: 0, descriptor: null, error: String((e && e.message) || e) };
    }
  }

  // Jarak Euclidean; cocok bila <= threshold (default 0.6, dari settings).
  function matchDescriptor(desc, ref, threshold) {
    if (!desc || !ref || desc.length !== 128 || ref.length !== 128) return { matched: false, distance: null };
    let s = 0;
    for (let i = 0; i < 128; i++) { const d = desc[i] - ref[i]; s += d * d; }
    const dist = Math.sqrt(s);
    return { matched: dist <= threshold, distance: Math.round(dist * 1000) / 1000 };
  }

  window.FaceVerify = { loadFaceModels, verifyFaceImage, matchDescriptor };
})();

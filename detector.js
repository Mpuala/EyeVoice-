/* ============================================================
   EyeVoice — Detetor de piscadas (navegador, sem backend).

   - Câmara: navigator.mediaDevices.getUserMedia (vídeo espelhado).
   - Visão: MediaPipe Tasks Vision (FaceLandmarker) carregado por CDN.
   - Medida: EAR (Eye Aspect Ratio) dos pontos de cada olho.
   - Eventos: piscada curta -> window.eyeVoiceBlink('yes');
              piscada dupla -> window.eyeVoiceBlink('no').

   Se o modelo não carregar (sem internet, por exemplo), a aplicação
   continua funcional com os botões Sim/Não e as teclas Enter/Esc.
   ============================================================ */

const MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const VISION_WASM =
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const VISION_MODULE =
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

// Pontos faciais do FaceLandmarker para cada olho (mesma topologia do FaceMesh).
const RIGHT_EYE = [33, 160, 159, 133, 153, 144];
const LEFT_EYE = [362, 385, 387, 263, 373, 380];

const state = {
    landmarker: null,
    loading: false,
    running: false,
    stream: null,
    raf: 0,
    lastVideoTime: -1,
    closedFrames: 0,
    eyesOpen: true,
    lastBlinkAt: 0,
    doubleGapMs: 850, // duas piscadas dentro deste intervalo = "Não"
    minClosedFrames: 3 // frames consecutivos com EAR baixo = olho fechado
};

const $ = (selector) => document.querySelector(selector);

function currentThreshold() {
    const value = Number(localStorage.getItem("eyevoice_blink_threshold"));
    return Number.isFinite(value) && value > 0 ? value : 0.20;
}

function eyeEar(landmarks, indices) {
    const p = indices.map((i) => landmarks[i]);
    const vertical =
        Math.hypot(p[1].x - p[5].x, p[1].y - p[5].y) +
        Math.hypot(p[2].x - p[4].x, p[2].y - p[4].y);
    const horizontal = Math.hypot(p[0].x - p[3].x, p[0].y - p[3].y);
    return horizontal < 1e-6 ? 1 : vertical / (2 * horizontal);
}

function showToast(message) {
    const body = $("#toastMessage");
    if (!body) return;
    body.textContent = message;
    if (window.bootstrap?.Toast) {
        window.bootstrap.Toast.getOrCreateInstance($("#appToast")).show();
    }
}

function setFaceStatus(text) {
    const el = $("#faceStatus");
    if (el) el.textContent = text;
}

async function ensureModel() {
    if (state.landmarker || state.loading) return state.landmarker;
    state.loading = true;
    setFaceStatus("A carregar o modelo de visão (MediaPipe)…");
    
    let vision;
    try {
        vision = await import(VISION_MODULE);
    } catch (error) {
        state.loading = false;
        setFaceStatus("Modelo de visão indisponível (sem internet?). Use os botões Sim/Não.");
        throw error;
    }
    
    const { FilesetResolver, FaceLandmarker } = vision;
    const fileset = await FilesetResolver.forVisionTasks(VISION_WASM);
    const makeOptions = (delegate) => ({
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: "VIDEO",
        numFaces: 1
    });
    
    try {
        state.landmarker = await FaceLandmarker.createFromOptions(fileset, makeOptions("GPU"));
    } catch {
        state.landmarker = await FaceLandmarker.createFromOptions(fileset, makeOptions("CPU"));
    }
    state.loading = false;
    return state.landmarker;
}

async function startCamera() {
    if (state.running) {
        stopCamera();
        return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
        showToast("Este navegador não suporta câmara. Use os botões Sim/Não.");
        return;
    }
    
    try {
        await ensureModel();
        state.stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false
        });
    } catch (error) {
        console.error("Câmara/MediaPipe indisponível:", error);
        showToast("Não foi possível abrir a câmara. Verifique as permissões e se a página está em https ou localhost.");
        state.loading = false;
        return;
    }
    
    const video = $("#cameraVideo");
    video.srcObject = state.stream;
    await video.play();
    video.classList.add("active");
    $("#cameraPlaceholder").classList.add("d-none");
    $("#eyeStatusDot").classList.add("active");
    $("#eyeStatus").textContent = "ativa";
    $("#cameraBtnLabel").textContent = "Desativar câmara";
    state.running = true;
    state.lastVideoTime = -1;
    setFaceStatus("Rosto a seguir. Piscada curta = Sim; piscada dupla = Não.");
    state.raf = requestAnimationFrame(loop);
}

function stopCamera() {
    cancelAnimationFrame(state.raf);
    state.running = false;
    if (state.stream) {
        state.stream.getTracks().forEach((track) => track.stop());
        state.stream = null;
    }
    const video = $("#cameraVideo");
    video.srcObject = null;
    video.classList.remove("active");
    $("#cameraPlaceholder").classList.remove("d-none");
    const dot = $("#eyeStatusDot");
    dot.classList.remove("active", "closed");
    $("#eyeStatus").textContent = "desligada";
    $("#cameraBtnLabel").textContent = "Ativar câmara";
    setFaceStatus("Câmara desligada. Toque em “Ativar câmara”.");
    $("#earValue").textContent = "—";
    state.closedFrames = 0;
    state.eyesOpen = true;
}

function loop() {
    if (!state.running) return;
    const video = $("#cameraVideo");
    if (
        state.landmarker &&
        video.readyState >= 2 &&
        video.currentTime !== state.lastVideoTime
    ) {
        state.lastVideoTime = video.currentTime;
        let result = null;
        try {
            result = state.landmarker.detectForVideo(video, performance.now());
        } catch (error) {
            console.info("Falha na deteção do frame:", error);
        }
        processResult(result);
    }
    state.raf = requestAnimationFrame(loop);
}

function processResult(result) {
    const landmarks = result?.faceLandmarks?.[0];
    const dot = $("#eyeStatusDot");
    
    if (!landmarks) {
        setFaceStatus("Sem rosto visível na câmara.");
        dot.classList.remove("closed");
        return;
    }
    
    const ear = (eyeEar(landmarks, RIGHT_EYE) + eyeEar(landmarks, LEFT_EYE)) / 2;
    $("#earValue").textContent = ear.toFixed(3);
    const closed = ear < currentThreshold();
    
    if (closed) {
        state.closedFrames += 1;
        dot.classList.add("closed");
        dot.classList.remove("active");
        if (state.eyesOpen && state.closedFrames >= state.minClosedFrames) {
            state.eyesOpen = false; // piscada em curso
        }
    } else {
        dot.classList.remove("closed");
        dot.classList.add("active");
        if (!state.eyesOpen) {
            // Olhos reabertos: piscada concluída.
            const now = performance.now();
            const kind = now - state.lastBlinkAt <= state.doubleGapMs ? "no" : "yes";
            state.lastBlinkAt = now;
            if (window.eyeVoiceBlink?.[kind]) window.eyeVoiceBlink[kind]();
        }
        state.closedFrames = 0;
        state.eyesOpen = true;
    }
    
    setFaceStatus("Rosto detetado. Piscada curta = Sim; piscada dupla = Não.");
}

document.addEventListener("DOMContentLoaded", () => {
    const button = $("#cameraBtn");
    if (button) button.addEventListener("click", startCamera);
});

window.addEventListener("beforeunload", stopCamera);
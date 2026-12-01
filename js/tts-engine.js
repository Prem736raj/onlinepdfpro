// ========== TTS ENGINE ==========
let synth = window.speechSynthesis;
let utterance = null;
let allVoices = [];
let isPlaying = false;
let isPaused = false;
let progressInterval = null;
let startTime = 0;
let pausedTotalMs = 0;
let pauseStartedAt = 0;
let currentTotalSeconds = 0;
let playbackGeneration = 0;
let activeText = '';
let activeChunks = [];
let activeChunkIndex = 0;
let ttsStatusTimer = null;
let ttsHistory = [];

const PLAY_ICON_SVG = '<svg width="38" height="38" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="margin-left:4px;"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>';
const PAUSE_ICON_SVG = '<svg width="36" height="36" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>';

function showTtsStatus(message, type) {
    const el = document.getElementById('ttsStatus');
    if (!el) return;
    clearTimeout(ttsStatusTimer);
    el.textContent = message;
    el.className = 'tts-status show' + (type ? ' ' + type : '');
    ttsStatusTimer = setTimeout(() => {
        el.className = 'tts-status';
    }, 4500);
}

try {
    const storedHistory = JSON.parse(localStorage.getItem('ttsHistory') || '[]');
    ttsHistory = Array.isArray(storedHistory)
        ? storedHistory.filter(item => item && typeof item.text === 'string' && item.text.length <= 100000)
            .slice(0, 10)
            .map(item => ({
                text: item.text,
                preview: typeof item.preview === 'string' ? item.preview.slice(0, 100) : item.text.slice(0, 80),
                time: typeof item.time === 'string' ? item.time : ''
            }))
        : [];
} catch (error) {
    ttsHistory = [];
}

// Load voices
function loadVoices() {
    if (!synth) {
        const playBtn = document.getElementById('playBtn');
        if (playBtn) playBtn.disabled = true;
        showTtsStatus('Speech playback is unavailable in this browser. TXT export still works.', 'error');
        return;
    }
    allVoices = synth.getVoices();
    filterVoices();
    if (allVoices.length === 0) {
        synth.onvoiceschanged = () => {
            allVoices = synth.getVoices();
            filterVoices();
        };
    }
}

function filterVoices() {
    const filter = document.getElementById('langFilter').value;
    const select = document.getElementById('voiceSelect');
    const prevValue = select.value;
    select.innerHTML = '';

    let filtered = allVoices;
    if (filter !== 'all') {
        filtered = allVoices.filter(v => v.lang.toLowerCase().startsWith(filter.toLowerCase()));
    }

    if (filtered.length === 0) {
        filtered = allVoices;
    }

    filtered.forEach((voice) => {
        const opt = document.createElement('option');
        opt.value = String(allVoices.indexOf(voice));
        opt.textContent = `${voice.name} (${voice.lang})`;
        select.appendChild(opt);
    });

    if (prevValue && Array.from(select.options).some(o => o.value === prevValue)) {
        select.value = prevValue;
    }
}

// Tab switching
function switchTab(tab) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.input-section').forEach(s => s.classList.remove('active'));

    if (tab === 'text') {
        document.querySelectorAll('.tab-btn')[0].classList.add('active');
        document.getElementById('textTab').classList.add('active');
    } else {
        document.querySelectorAll('.tab-btn')[1].classList.add('active');
        document.getElementById('pdfTab').classList.add('active');
    }
}

// PDF Upload handling
document.getElementById('pdfInput').addEventListener('change', async function (e) {
    const file = e.target.files[0];
    if (!file) return;
    try {
        if (window.pdfjsLib && pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
            pdfjsLib.GlobalWorkerOptions.workerSrc = '/js/vendor/pdfjs/pdf.worker.min.js';
        }
        document.getElementById('pdfFileName').textContent = file.name;
        document.getElementById('pdfFileName').style.display = 'block';
        document.getElementById('uploadBox').classList.add('loaded');

        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ isEvalSupported: false, data: arrayBuffer }).promise;
        let fullText = '';

        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const content = await page.getTextContent();
            const pageText = content.items.map(item => item.str).join(' ');
            fullText += pageText + '\n\n';
        }

        document.getElementById('textInput').value = fullText.trim();
        updateStats();
        switchTab('text');
        await pdf.destroy();
        if (!fullText.trim()) {
            showTtsStatus('No searchable text was found in this PDF. Try OCR / Image to Text first.', 'error');
        } else {
            showTtsStatus(`Extracted text from ${file.name}. Press Play to listen.`, 'success');
        }
    } catch (error) {
        e.target.value = '';
        document.getElementById('pdfFileName').textContent = 'Could not read PDF. Choose a valid, unencrypted PDF and try again.';
        document.getElementById('uploadBox').classList.remove('loaded');
        showTtsStatus('Could not extract text from that PDF.', 'error');
    }
});

// Drag and drop
const uploadBox = document.getElementById('uploadBox');
uploadBox.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadBox.classList.add('dragover');
});

uploadBox.addEventListener('dragleave', () => {
    uploadBox.classList.remove('dragover');
});

uploadBox.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadBox.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) {
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.getElementById('pdfInput');
        input.files = dt.files;
        input.dispatchEvent(new Event('change'));
    } else {
        showTtsStatus('Please drop a PDF file.', 'error');
    }
});

// Stats update
function updateStats() {
    const text = document.getElementById('textInput').value.trim();
    const words = text ? text.split(/\s+/).length : 0;
    const chars = text.length;
    const readMin = words ? Math.ceil(words / 150) : 0;

    document.getElementById('wordCount').textContent = `Words: ${words.toLocaleString()}`;
    document.getElementById('charCount').textContent = `Characters: ${chars.toLocaleString()}`;
    document.getElementById('readTime').textContent = `Reading Time: ~${readMin} min`;
}

document.getElementById('textInput').addEventListener('input', updateStats);

// ========== MAIN PLAY/PAUSE/STOP ==========
function togglePlay() {
    if (!synth) {
        showTtsStatus('Speech playback is unavailable in this browser.', 'error');
        return;
    }
    const text = document.getElementById('textInput').value.trim();
    if (!text) {
        showTtsStatus('Please enter text or upload a PDF first.', 'error');
        return;
    }

    if (isPaused) {
        if (pauseStartedAt) {
            pausedTotalMs += Date.now() - pauseStartedAt;
            pauseStartedAt = 0;
        }
        synth.resume();
        isPaused = false;
        isPlaying = true;
        updatePlayButton('playing');
        document.getElementById('waveContainer').classList.add('active');
        return;
    }

    if (isPlaying) {
        synth.pause();
        pauseStartedAt = Date.now();
        isPaused = true;
        isPlaying = false;
        updatePlayButton('paused');
        document.getElementById('waveContainer').classList.remove('active');
        return;
    }

    // Start fresh
    stopAudio();
    speakText(text);
}

function speakFromChunk(chunkIndex, recordHistory) {
    if (!synth || !activeChunks.length) return;
    const generation = ++playbackGeneration;
    activeChunkIndex = Math.max(0, Math.min(chunkIndex, activeChunks.length - 1));

    function speakNextChunk() {
        if (generation !== playbackGeneration) return;
        if (activeChunkIndex >= activeChunks.length) {
            stopAudio();
            return;
        }

        const chunkText = activeChunks[activeChunkIndex];
        utterance = new SpeechSynthesisUtterance(chunkText);

        const voiceIndex = parseInt(document.getElementById('voiceSelect').value, 10);
        if (!Number.isNaN(voiceIndex) && allVoices[voiceIndex]) {
            utterance.voice = allVoices[voiceIndex];
        }
        utterance.rate = parseFloat(document.getElementById('speedRange').value) || 1;
        utterance.pitch = parseFloat(document.getElementById('pitchRange').value) || 1;
        utterance.volume = parseFloat(document.getElementById('volumeRange').value);

        utterance.onstart = () => {
            if (generation !== playbackGeneration) return;
            isPlaying = true;
            isPaused = false;
            updatePlayButton('playing');
            document.getElementById('waveContainer').classList.add('active');
            document.getElementById('nowPlayingText').textContent =
                chunkText.length > 100 ? chunkText.substring(0, 100) + '...' : chunkText;
        };

        utterance.onend = () => {
            if (generation !== playbackGeneration) return;
            activeChunkIndex++;
            if (activeChunkIndex < activeChunks.length) {
                speakNextChunk();
            } else {
                stopAudio();
            }
        };

        utterance.onerror = (ev) => {
            if (generation !== playbackGeneration) return;
            if (ev && ev.error === 'interrupted') return;
            stopAudio();
        };

        synth.speak(utterance);
    }

    if (recordHistory) {
        addToHistory(activeText);
    }
    speakNextChunk();
}

function speakText(text) {
    if (!synth) return;
    activeText = text;
    activeChunks = splitTextIntoChunks(text, 180);
    activeChunkIndex = 0;

    startTime = Date.now();
    pausedTotalMs = 0;
    pauseStartedAt = 0;
    const rate = parseFloat(document.getElementById('speedRange').value) || 1;
    currentTotalSeconds = Math.max(1, (text.length / 15) * (1 / rate));
    startProgressTracking(currentTotalSeconds);

    speakFromChunk(0, true);
}

function applyLiveSpeechSettings() {
    if (!synth || !isPlaying || isPaused || !activeChunks.length) return;
    const rate = parseFloat(document.getElementById('speedRange').value) || 1;
    currentTotalSeconds = Math.max(1, (activeText.length / 15) * (1 / rate));
    document.getElementById('totalTime').textContent = formatTime(currentTotalSeconds);
    playbackGeneration++;
    synth.cancel();
    speakFromChunk(activeChunkIndex, false);
}

function splitTextIntoChunks(text, maxWords) {
    const words = text.split(/\s+/).filter(Boolean);
    const chunks = [];
    for (let i = 0; i < words.length; i += maxWords) {
        chunks.push(words.slice(i, i + maxWords).join(' '));
    }
    return chunks;
}

function stopAudio() {
    playbackGeneration++;
    if (synth) synth.cancel();
    isPlaying = false;
    isPaused = false;
    pausedTotalMs = 0;
    pauseStartedAt = 0;
    updatePlayButton('stopped');
    document.getElementById('waveContainer').classList.remove('active');
    document.getElementById('progressFill').style.width = '0%';
    document.getElementById('currentTime').textContent = '0:00';
    clearInterval(progressInterval);
}

function restartAudio() {
    stopAudio();
    const text = document.getElementById('textInput').value.trim();
    if (text) {
        speakText(text);
    } else {
        showTtsStatus('Enter or upload text first.', 'error');
    }
}

function updatePlayButton(state) {
    const btn = document.getElementById('playBtn');
    if (!btn) return;
    btn.className = 'play-btn';
    if (state === 'playing') {
        btn.innerHTML = PAUSE_ICON_SVG;
        btn.classList.add('playing');
        btn.setAttribute('aria-label', 'Pause speech');
        btn.setAttribute('title', 'Pause');
    } else if (state === 'paused') {
        btn.innerHTML = PLAY_ICON_SVG;
        btn.classList.add('paused');
        btn.setAttribute('aria-label', 'Resume speech');
        btn.setAttribute('title', 'Resume');
    } else {
        btn.innerHTML = PLAY_ICON_SVG;
        btn.setAttribute('aria-label', 'Play speech');
        btn.setAttribute('title', 'Play');
    }
}

// ========== SPEED, PITCH, VOLUME CONTROLS ==========
function increaseSpeed() {
    const range = document.getElementById('speedRange');
    let val = parseFloat(range.value);
    if (val < 3) {
        val = Math.min(3, Math.round((val + 0.25) * 100) / 100);
        range.value = val;
        updateSpeedDisplay();
    }
}

function decreaseSpeed() {
    const range = document.getElementById('speedRange');
    let val = parseFloat(range.value);
    if (val > 0.25) {
        val = Math.max(0.25, Math.round((val - 0.25) * 100) / 100);
        range.value = val;
        updateSpeedDisplay();
    }
}

function updateSpeedDisplay() {
    const val = parseFloat(document.getElementById('speedRange').value);
    const label = val.toFixed(2).replace(/0$/, '') + 'x';
    document.getElementById('speedValue').textContent = label;
    document.getElementById('speedDisplay').textContent = label;
    applyLiveSpeechSettings();
}

function updatePitchDisplay() {
    const val = parseFloat(document.getElementById('pitchRange').value);
    document.getElementById('pitchValue').textContent = val.toFixed(1);
    applyLiveSpeechSettings();
}

function updateVolumeDisplay() {
    const val = parseFloat(document.getElementById('volumeRange').value);
    document.getElementById('volumeValue').textContent = Math.round(val * 100) + '%';
    applyLiveSpeechSettings();
}

// ========== PROGRESS BAR ==========
function startProgressTracking(totalSeconds) {
    clearInterval(progressInterval);
    currentTotalSeconds = Math.max(1, totalSeconds);
    document.getElementById('totalTime').textContent = formatTime(currentTotalSeconds);

    progressInterval = setInterval(() => {
        if (!isPlaying || isPaused) return;
        const elapsedMs = Math.max(0, Date.now() - startTime - pausedTotalMs);
        const elapsed = elapsedMs / 1000;
        const progress = Math.min((elapsed / currentTotalSeconds) * 100, 100);

        document.getElementById('progressFill').style.width = progress + '%';
        document.getElementById('currentTime').textContent = formatTime(elapsed);

        if (progress >= 100) {
            clearInterval(progressInterval);
        }
    }, 200);
}

function formatTime(seconds) {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const mins = Math.floor(safe / 60);
    const secs = Math.floor(safe % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// ========== TEMPLATES ==========
function loadTemplate(type) {
    const templates = {
        greeting: "Hello! Welcome to OnlinePDFPro. We offer text to speech, PDF conversion, and document tools online.",
        story: "Once upon a time, in a small village surrounded by mountains, there lived a young girl named Maya. She loved reading books and dreaming about faraway lands. One day, she found a magical book in her grandmother's attic that could transport her to any story she read.",
        news: "Breaking News: Scientists have made a groundbreaking discovery in renewable energy. A new type of solar panel can generate electricity even at night using infrared radiation from the Earth's surface. This technology could revolutionize how we power our homes and cities.",
        poem: "The Road Not Taken by Robert Frost. Two roads diverged in a yellow wood, And sorry I could not travel both. And be one traveler, long I stood. And looked down one as far as I could. To where it bent in the undergrowth.",
        hindi: "नमस्ते! ऑनलाइन पीडीएफ प्रो में आपका स्वागत है। यह भारत की सबसे अच्छी मुफ्त पीडीएफ वेबसाइट है। हम टेक्स्ट टू स्पीच, पीडीएफ कनवर्टर, और बहुत कुछ मुफ्त में प्रदान करते हैं।"
    };

    document.getElementById('textInput').value = templates[type] || '';
    updateStats();
}

// ========== QUICK ACTIONS ==========
async function copyText() {
    const text = document.getElementById('textInput').value;
    if (!text.trim()) {
        showTtsStatus('No text to copy yet.', 'error');
        return;
    }
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            const ta = document.getElementById('textInput');
            ta.select();
            document.execCommand('copy');
        }
        showTtsStatus('Text copied to clipboard.', 'success');
    } catch (err) {
        showTtsStatus('Clipboard permission blocked. Copy directly from the text box.', 'error');
    }
}

function clearText() {
    document.getElementById('textInput').value = '';
    stopAudio();
    updateStats();
    document.getElementById('nowPlayingText').textContent = '— No text loaded —';
    showTtsStatus('Text cleared.', 'success');
}

function downloadText() {
    const text = document.getElementById('textInput').value;
    if (!text.trim()) {
        showTtsStatus('No text to download yet.', 'error');
        return;
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'text-from-onlinepdfpro.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showTtsStatus('TXT file downloaded.', 'success');
}

// ========== HISTORY ==========
function addToHistory(text) {
    const preview = text.substring(0, 80) + (text.length > 80 ? '...' : '');
    const time = new Date().toLocaleTimeString();

    ttsHistory.unshift({ text: text, preview: preview, time: time });
    if (ttsHistory.length > 10) ttsHistory.pop();

    try {
        localStorage.setItem('ttsHistory', JSON.stringify(ttsHistory));
    } catch (e) {
        // Ignore quota errors
    }
    renderHistory();
}

function renderHistory() {
    const list = document.getElementById('historyList');
    if (!list) return;

    if (ttsHistory.length === 0) {
        const empty = document.createElement('p');
        empty.style.cssText = 'text-align:center;color:#94a3b8;padding:20px';
        empty.textContent = 'No history yet.';
        list.replaceChildren(empty);
        return;
    }

    const fragment = document.createDocumentFragment();
    ttsHistory.forEach((item, i) => {
        const row = document.createElement('div');
        row.className = 'history-item';
        const preview = document.createElement('span');
        preview.className = 'history-text';
        preview.textContent = String(item.preview || '');
        const play = document.createElement('button');
        play.type = 'button';
        play.className = 'history-play';
        play.textContent = 'Play';
        play.addEventListener('click', () => playFromHistory(i));
        row.append(preview, play);
        fragment.appendChild(row);
    });
    list.replaceChildren(fragment);
}

function playFromHistory(index) {
    const item = ttsHistory[index];
    if (!item) return;
    document.getElementById('textInput').value = item.text;
    updateStats();
    switchTab('text');
    stopAudio();
    setTimeout(() => speakText(item.text), 200);
}

// ========== INIT ==========
window.addEventListener('load', () => {
    loadVoices();
    renderHistory();
    updateStats();
    const voiceSelect = document.getElementById('voiceSelect');
    if (voiceSelect) {
        voiceSelect.addEventListener('change', applyLiveSpeechSettings);
    }
});

if (synth && synth.onvoiceschanged !== undefined) {
    synth.onvoiceschanged = loadVoices;
}

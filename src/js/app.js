/**
 * OnlinePDFPro - Main Application JavaScript
 * Shared site behavior and upload guidance
 */

// =========================================
// Smart Email Handler (Gmail web on desktop, native app on mobile)
// =========================================

function smartEmail(e) {
    if (e) e.preventDefault();
    var isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
        || (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024);
    if (isMobile) {
        window.location.href = 'mailto:support@onlinepdfpro.com?subject=OnlinePDFPro%20Feedback';
    } else {
        window.open('https://mail.google.com/mail/?view=cm&fs=1&to=support@onlinepdfpro.com&su=OnlinePDFPro%20Feedback', '_blank');
    }
}

// =========================================
// Theme Management (Dark/Light Mode)
// =========================================

const ThemeManager = {
    init() {
        const savedTheme = localStorage.getItem('doctools-theme');
        const hasExplicitTheme = savedTheme === 'light' || savedTheme === 'dark';
        const mediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
        const initialTheme = hasExplicitTheme ? savedTheme : (mediaQuery && mediaQuery.matches ? 'dark' : 'light');
        this.setTheme(initialTheme, hasExplicitTheme);

        if (!hasExplicitTheme && mediaQuery) {
            const applySystemTheme = (event) => {
                if (!localStorage.getItem('doctools-theme')) {
                    this.setTheme(event.matches ? 'dark' : 'light', false);
                }
            };
            if (mediaQuery.addEventListener) mediaQuery.addEventListener('change', applySystemTheme);
            else if (mediaQuery.addListener) mediaQuery.addListener(applySystemTheme);
        }

        // Theme toggle button
        const toggleBtn = document.getElementById('themeToggle');
        if (toggleBtn) {
            toggleBtn.addEventListener('click', () => this.toggle());
        }
    },

    setTheme(theme, persist = true) {
        if (theme !== 'light' && theme !== 'dark') theme = 'light';
        document.documentElement.setAttribute('data-theme', theme);
        if (persist) localStorage.setItem('doctools-theme', theme);
    },

    toggle() {
        const current = document.documentElement.getAttribute('data-theme');
        this.setTheme(current === 'dark' ? 'light' : 'dark');
    }
};

// =========================================
// Mobile Menu & Global UI
// =========================================

const MobileMenu = {
    init() {
        const menuToggle = document.getElementById('menuToggle');
        const nav = document.getElementById('nav');
        const setMenuIcon = (button, icon) => {
            let span = button.querySelector('span[aria-hidden="true"]');
            if (!span) { span = document.createElement('span'); span.setAttribute('aria-hidden', 'true'); button.replaceChildren(span); }
            span.textContent = icon;
        };

        document.querySelectorAll('.menu-toggle').forEach((button) => {
            setMenuIcon(button, button.textContent.trim() || '☰');
            if (!button.getAttribute('aria-label') || button.getAttribute('aria-label') === 'Menu') {
                button.setAttribute('aria-label', 'Open menu');
            }
            button.setAttribute('aria-expanded', button.getAttribute('aria-expanded') || 'false');
            button.setAttribute('aria-controls', button.getAttribute('aria-controls') || 'nav');
            button.setAttribute('type', 'button');
        });

        if (menuToggle && nav) {
            const closeMenu = () => {
                nav.classList.remove('active');
                setMenuIcon(menuToggle, '☰');
                menuToggle.classList.remove('open');
                menuToggle.setAttribute('aria-expanded', 'false');
                menuToggle.setAttribute('aria-label', 'Open menu');
            };
            menuToggle.addEventListener('click', (e) => {
                e.stopPropagation();
                const isOpen = nav.classList.toggle('active');
                setMenuIcon(menuToggle, isOpen ? '✕' : '☰');
                menuToggle.classList.toggle('open', isOpen);
                menuToggle.setAttribute('aria-expanded', String(isOpen));
                menuToggle.setAttribute('aria-label', isOpen ? 'Close menu' : 'Open menu');
            });

            // Close menu when clicking outside
            document.addEventListener('click', (e) => {
                if (!nav.contains(e.target) && !menuToggle.contains(e.target)) {
                    closeMenu();
                }
            });

            // Close on nav link click (except install link)
            nav.querySelectorAll('.nav-link:not(.pwa-install-link)').forEach(link => {
                link.addEventListener('click', () => {
                    closeMenu();
                });
            });
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape' && nav.classList.contains('active')) {
                    closeMenu();
                    menuToggle.focus();
                }
            });
        }

        const directorySearch = document.getElementById('toolSearch');
        const query = new URLSearchParams(window.location.search).get('q');
        if (directorySearch && query) {
            directorySearch.value = query;
            directorySearch.dispatchEvent(new Event('input', { bubbles: true }));
        }


        // FAQ Accordion
        const faqItems = document.querySelectorAll('.faq-item');
        if (faqItems.length > 0) {
            faqItems.forEach(item => {
                const question = item.querySelector('.faq-question');
                if (question) {
                    question.addEventListener('click', () => {
                        const isActive = item.classList.contains('active');

                        // Close all others
                        faqItems.forEach(i => i.classList.remove('active'));

                        // Toggle current
                        if (!isActive) {
                            item.classList.add('active');
                        }
                    });
                }
            });
        }

        // Global Search Setup
        const globalSearch = document.getElementById('globalToolSearch');
        if (globalSearch) {
            globalSearch.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    const q = e.target.value.trim();
                    if (q) {
const targetUrl = `/tools?q=${encodeURIComponent(q)}`;
                        window.location.href = targetUrl;
                    }
                }
            });
        }

        // Mobile Search Toggle
        const mobileSearchToggle = document.getElementById('mobileSearchToggle');
        const mobileSearchBar = document.getElementById('mobileSearchBar');
        const mobileSearchClose = document.getElementById('mobileSearchClose');
        const mobileToolSearch = document.getElementById('mobileToolSearch');

        if (mobileSearchToggle && mobileSearchBar) {
            mobileSearchToggle.addEventListener('click', (e) => {
                e.stopPropagation();
                mobileSearchBar.classList.toggle('active');
                if (mobileSearchBar.classList.contains('active') && mobileToolSearch) {
                    setTimeout(() => mobileToolSearch.focus(), 100);
                }
            });

            if (mobileSearchClose) {
                mobileSearchClose.addEventListener('click', () => {
                    mobileSearchBar.classList.remove('active');
                });
            }

            if (mobileToolSearch) {
                mobileToolSearch.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        const q = e.target.value.trim();
                        if (q) {
const targetUrl = `/tools?q=${encodeURIComponent(q)}`;
                            window.location.href = targetUrl;
                        }
                    }
                });
            }

            // Close search bar when clicking outside
            document.addEventListener('click', (e) => {
                if (mobileSearchBar.classList.contains('active') &&
                    !mobileSearchBar.contains(e.target) &&
                    !mobileSearchToggle.contains(e.target)) {
                    mobileSearchBar.classList.remove('active');
                }
            });
        }
    }
};

// =========================================
// File Upload Handler
// =========================================

const FileUploader = {
    init(uploadZoneId, options = {}) {
        const zone = document.getElementById(uploadZoneId);
        if (!zone) return null;

        const config = {
            accept: options.accept || '*/*',
            multiple: options.multiple || false,
            onFilesSelected: options.onFilesSelected || (() => { }),
            maxSize: options.maxSize || 100 * 1024 * 1024,
            maxFiles: options.maxFiles || 100
        };

        const input = document.createElement('input');
        input.type = 'file';
        input.className = 'file-input';
        if (config.accept && config.accept !== '*/*') {
            input.accept = config.accept;
        }
        input.multiple = config.multiple;
        input.setAttribute('aria-label', options.ariaLabel || 'Choose files to upload');
        input.style.cssText = 'position:absolute;width:0;height:0;opacity:0;pointer-events:none;';
        zone.style.position = 'relative';
        zone.appendChild(input);

        zone.addEventListener('click', (e) => {
            if (e.target !== input) {
                input.click();
            }
        });

        input.addEventListener('change', (e) => {
            this.handleFiles(e.target.files, config);
            input.value = '';
        });

        zone.addEventListener('dragover', (e) => {
            e.preventDefault();
            zone.classList.add('dragover');
        });

        zone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            zone.classList.remove('dragover');
        });

        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            zone.classList.remove('dragover');
            this.handleFiles(e.dataTransfer.files, config);
        });

        // Setup full-page drag-and-drop overlay
        this._setupPageDrop(zone, config);

        return { zone, input, config };
    },

    _setupPageDrop(zone, config) {
        // Don't add if overlay already exists (multiple init calls)
        if (document.getElementById('pageDropOverlay')) return;

        const overlay = document.createElement('div');
        overlay.id = 'pageDropOverlay';
        overlay.className = 'page-drop-overlay';
        overlay.innerHTML = `
            <div class="page-drop-content">
                <div class="page-drop-icon">
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                        <polyline points="7 10 12 15 17 10"/>
                        <line x1="12" y1="15" x2="12" y2="3"/>
                    </svg>
                </div>
                <p class="page-drop-title">Drop your file here</p>
                <p class="page-drop-hint">Release to start processing</p>
            </div>
        `;
        document.body.appendChild(overlay);

        let dragCounter = 0;

        document.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dragCounter++;
            // Only show overlay if upload zone is visible (tool hasn't been used yet)
            if (zone.offsetParent !== null || zone.style.display !== 'none') {
                overlay.classList.add('active');
            }
        });

        document.addEventListener('dragleave', (e) => {
            e.preventDefault();
            dragCounter--;
            if (dragCounter <= 0) {
                dragCounter = 0;
                overlay.classList.remove('active');
            }
        });

        document.addEventListener('dragover', (e) => {
            e.preventDefault();
        });

        overlay.addEventListener('drop', (e) => {
            e.preventDefault();
            dragCounter = 0;
            overlay.classList.remove('active');
            this.handleFiles(e.dataTransfer.files, config);
        });
    },

    handleFiles(fileList, config) {
        const inferredTypes = {pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',bmp:'image/bmp',heic:'image/heic',heif:'image/heif'};
        const files = Array.from(fileList, file => {
            const type = inferredTypes[file.name.split('.').pop().toLowerCase()];
            return !file.type && type ? new File([file],file.name,{type,lastModified:file.lastModified}) : file;
        });
        if (files.length > config.maxFiles) {
            Toast.error(`Maximum ${config.maxFiles} files allowed.`);
            return;
        }
        const validFiles = files.filter(file => {
            if (!file.size) { Toast.error(`${file.name} is empty. Choose a file with content.`); return false; }
            const accepted = String(config.accept || '*/*').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
            const type = String(file.type || '').toLowerCase();
            const name = file.name.toLowerCase();
            if (accepted.length > 0 && !accepted.some(value => value === '*/*' || value === '*' || (value.startsWith('.') ? name.endsWith(value) : value.endsWith('/*') ? type.startsWith(value.slice(0, -1)) : type === value))) {
                Toast.error(`${file.name} is not a supported file type. Choose ${config.accept}.`);
                return false;
            }
            if (file.size > config.maxSize) {
                Toast.error(`${file.name} is too large. Maximum size is ${this.formatSize(config.maxSize)}.`);
                return false;
            }
            return true;
        });
        if (validFiles.length > 0) {
            if (window.OnlinePDFPro) {
                window.OnlinePDFPro._currentFiles = validFiles.map(f => ({
                    name: f.name,
                    size: f.size,
                    type: f.type
                }));
            }
            config.onFilesSelected(validFiles);
        }
    },

    formatSize(bytes) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }
};

const ProcessingInfo = {
    init() {
        if (document.querySelector('.processing-info')) return;
        const fileInput = document.querySelector('input[type="file"]');
        if (!fileInput) return;
        const path = window.location.pathname.toLowerCase();
        const externalProcessing = /chat-with-pdf|pdf-summarizer|pdf-to-flashcards|image-to-text|pdf-to-word|remove-background/.test(path);
        const accept = fileInput.getAttribute('accept');
        const formats = accept && accept !== '*/*'
            ? accept.replace(/image\//g, '').replace(/application\//g, '').replace(/,/g, ', ')
            : 'the formats listed in the upload area';
        const maxMatch = document.body.innerText.match(/(?:Max(?:imum)?(?:\s+file)?(?:\s+size)?\s*:?\s*|up to\s+)([0-9]+\s*(?:MB|GB|KB))/i);
        const maxSize = maxMatch
            ? maxMatch[1]
            : (fileInput.getAttribute('data-max-size') || '100 MB');
        const note = document.createElement('aside');
        note.className = 'processing-info';
        note.setAttribute('role', 'note');
        const heading = document.createElement('strong');
        heading.textContent = 'Before you upload';
        const formatLine = document.createElement('span');
        formatLine.textContent = `Supported formats: ${formats}. Maximum size: ${maxSize}.`;
        const processingLine = document.createElement('span');
        processingLine.textContent = externalProcessing
            ? 'This tool may send the file or extracted text to an external AI/OCR service. Review the tool details before uploading.'
            : 'Processing method varies by tool. Review the details on this page before uploading.';
        const timingLine = document.createElement('span');
        timingLine.textContent = 'Most standard files finish within a few seconds; AI and OCR tasks may take longer. If processing fails, your original file is unchanged and you can try again.';
        note.append(heading, formatLine, processingLine, timingLine);
        const anchor = fileInput.closest('.upload-zone, .upload-area, .drop-zone, .upload-box, .file-upload, .tool-upload') || fileInput.parentElement;
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(note, anchor.nextSibling);
        else if (document.querySelector('main')) document.querySelector('main').prepend(note);
    }
};

// =========================================
// Accessibility enhancements for legacy tool shells
// =========================================

const AccessibilityEnhancements = {
    init() {
        document.querySelectorAll('input[type="file"]').forEach((input) => {
            if (!input.getAttribute('aria-label') && !input.getAttribute('aria-labelledby')) {
                const explicitLabel = input.id
                    ? Array.from(document.querySelectorAll('label')).find((label) => label.htmlFor === input.id)
                    : null;
                const zone = input.closest('.upload-zone, .upload-area, .drop-zone, .upload-box, .file-upload, .tool-upload');
                const visibleText = explicitLabel?.textContent?.trim() ||
                    zone?.querySelector('h2, h3, .upload-text, .upload-title, p')?.textContent?.trim() || '';
                const compactText = visibleText.replace(/\s+/g, ' ').slice(0, 80);
                input.setAttribute('aria-label', compactText || 'Choose a file to upload');
            }

            // A number of older pages make the entire upload card clickable
            // without exposing a keyboard target. Add a semantic button role
            // only when there is no nested button/link that would create
            // conflicting interactive controls.
            const zone = input.closest('.upload-zone, .upload-area, .drop-zone, .upload-box, .file-upload, .tool-upload');
            if (zone && !zone.hasAttribute('tabindex') && !zone.querySelector('button, a')) {
                zone.setAttribute('role', 'button');
                zone.setAttribute('tabindex', '0');
                zone.setAttribute('aria-label', zone.getAttribute('aria-label') || input.getAttribute('aria-label'));
                zone.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        input.click();
                    }
                });
            }
        });

        document.querySelectorAll('canvas').forEach((canvas) => {
            if (!canvas.getAttribute('aria-label') && !canvas.getAttribute('aria-labelledby')) {
                canvas.setAttribute('role', 'img');
                canvas.setAttribute('aria-label', 'Interactive document preview canvas');
            }
        });
    }
};

// =========================================
// Progress Handler
// =========================================

const ProgressHandler = {
    create(containerId) {
        const container = document.getElementById(containerId);
        if (!container) return null;
        container.innerHTML = `<div class="progress-bar"><div class="progress-fill" style="width: 0%"></div></div><div class="progress-text"><span class="progress-status">Ready</span><span class="progress-percent">0%</span></div>`;
        return {
            update(percent, status = '') {
                const fill = container.querySelector('.progress-fill');
                const percentText = container.querySelector('.progress-percent');
                const statusText = container.querySelector('.progress-status');
                fill.style.width = `${percent}%`;
                percentText.textContent = `${Math.round(percent)}%`;
                if (status) statusText.textContent = status;
            },
            complete(status = 'Complete') { this.update(100, status); },
            reset() { this.update(0, 'Ready'); }
        };
    }
};

// =========================================
// Recently Used Tools
// =========================================

const RecentlyUsed = {
    KEY: 'doctools-recent',
    MAX_ITEMS: 6,
    get() { try { return JSON.parse(localStorage.getItem(this.KEY)) || []; } catch { return []; } },
    add(toolId, toolName) {
        let recent = this.get();
        recent = recent.filter(item => item.id !== toolId);
        recent.unshift({ id: toolId, name: toolName, timestamp: Date.now() });
        recent = recent.slice(0, this.MAX_ITEMS);
        localStorage.setItem(this.KEY, JSON.stringify(recent));
    },
    clear() { localStorage.removeItem(this.KEY); }
};

// =========================================
// Auto-Clear Timer
// =========================================

const AutoClear = {
    timers: [],
    start(seconds, onComplete, displayElement) {
        let remaining = seconds;
        const update = () => {
            const mins = Math.floor(remaining / 60);
            const secs = remaining % 60;
            if (displayElement) displayElement.textContent = `Files will be cleared in ${mins}:${secs.toString().padStart(2, '0')}`;
            if (remaining <= 0) { onComplete(); return; }
            remaining--;
            const timerId = setTimeout(update, 1000);
            this.timers.push(timerId);
        };
        update();
    },
    clearAll() { this.timers.forEach(id => clearTimeout(id)); this.timers = []; }
};

// =========================================
// History Database (IndexedDB)
// =========================================

const HistoryDB = {
    DB_NAME: 'OnlinePDFPro-History-v2',
    DB_VERSION: 1,
    STORE_NAME: 'files',
    _db: null,
    _initPromise: null,
    async init() {
        if (this._db) return this._db;
        if (this._initPromise) return this._initPromise;
        this._initPromise = new Promise((resolve, reject) => {
            try {
                const request = indexedDB.open(this.DB_NAME, this.DB_VERSION);
                request.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(this.STORE_NAME)) {
                        const store = db.createObjectStore(this.STORE_NAME, { keyPath: 'id', autoIncrement: true });
                        store.createIndex('date', 'date', { unique: false });
                        store.createIndex('tool', 'tool', { unique: false });
                    }
                };
                request.onsuccess = (e) => {
                    this._db = e.target.result;
                    resolve(this._db);
                };
                request.onerror = (e) => reject(e.target.error);
            } catch (err) { reject(err); }
        });
        return this._initPromise;
    },
    _getToolName() {
        const titleEl = document.querySelector('.tool-title');
        if (titleEl) return titleEl.textContent.split('\u2014')[0].split('\u2013')[0].split('—')[0].split('–')[0].trim();
        return document.title.split('|')[0].trim() || 'Unknown Tool';
    },
    async saveEntry(blob, filename, originalFiles = null) {
        try {
            const db = await this.init();
            if (!db) return;
            const entry = {
                filename: filename,
                tool: this._getToolName(),
                size: blob.size,
                type: blob.type || 'application/octet-stream',
                date: new Date().toISOString(),
                blob: blob,
                originalFiles: originalFiles || (window.OnlinePDFPro ? window.OnlinePDFPro._currentFiles : null)
            };
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE_NAME, 'readwrite');
                const store = tx.objectStore(this.STORE_NAME);
                const req = store.add(entry);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
        } catch (err) { console.warn('[HistoryDB] Save failed:', err); }
    },
    async getAll() {
        try {
            const db = await this.init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE_NAME, 'readonly');
                const store = tx.objectStore(this.STORE_NAME);
                const req = store.getAll();
                req.onsuccess = () => resolve(req.result.sort((a, b) => new Date(b.date) - new Date(a.date)));
                req.onerror = () => reject(req.error);
            });
        } catch (err) { return []; }
    },
    async getFile(id) {
        try {
            const db = await this.init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE_NAME, 'readonly');
                const store = tx.objectStore(this.STORE_NAME);
                const req = store.get(id);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
        } catch (err) { return null; }
    },
    async deleteEntry(id) {
        try {
            const db = await this.init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE_NAME, 'readwrite');
                const store = tx.objectStore(this.STORE_NAME);
                const req = store.delete(id);
                req.onsuccess = () => resolve();
                req.onerror = () => reject(req.error);
            });
        } catch (err) { console.warn('[HistoryDB] Delete failed:', err); }
    },
    async clearAll() {
        try {
            const db = await this.init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE_NAME, 'readwrite');
                const store = tx.objectStore(this.STORE_NAME);
                const req = store.clear();
                req.onsuccess = () => resolve();
                req.onerror = () => reject(req.error);
            });
        } catch (err) { console.warn('[HistoryDB] Clear failed:', err); }
    },
    async getStorageUsage() {
        try {
            const entries = await this.getAll();
            const bytes = entries.reduce((sum, entry) => sum + (entry.size || 0), 0);
            return { bytes, count: entries.length };
        } catch (err) { return { bytes: 0, count: 0 }; }
    }
};

// =========================================
// Download Helper (with Rename Modal)
// =========================================

const Downloader = {
    addUniqueZipFiles(zip, results) {
        const used = new Set();
        for (const result of results) {
            const base = String(result.name || "file").replace(/[\\/]/g, "_");
            const dot = base.lastIndexOf("."), stem = dot > 0 ? base.slice(0,dot) : base, ext = dot > 0 ? base.slice(dot) : "";
            let name = base, count = 2;
            while (used.has(name.toLowerCase())) name = stem + "-" + count++ + ext;
            used.add(name.toLowerCase()); zip.file(name,result.blob);
        }
    },
    _lastBlob: null,
    _lastName: null,
    _cssInjected: false,
    _injectCSS() {
        if (this._cssInjected) return;
        this._cssInjected = true;
        const style = document.createElement('style');
        style.textContent = `
            .rename-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 10100; display: flex; align-items: flex-end; justify-content: center; opacity: 0; transition: opacity 0.3s ease; font-family: 'Inter', sans-serif; }
            .rename-overlay.active { opacity: 1; }
            .rename-sheet { background: var(--surface-1, #fff); width: 100%; max-width: 480px; border-radius: 20px 20px 0 0; padding: 28px 24px 32px; transform: translateY(100%); transition: transform 0.35s cubic-bezier(.22,1,.36,1); box-shadow: 0 -10px 40px rgba(0,0,0,0.15); }
            .rename-overlay.active .rename-sheet { transform: translateY(0); }
            .rename-sheet-title { display: flex; align-items: center; gap: 10px; font-size: 1.1rem; font-weight: 700; color: var(--text-primary, #1a1a2e); margin-bottom: 20px; }
            .rename-input-wrap { display: flex; align-items: center; gap: 0; border: 2px solid var(--border, #e2e8f0); border-radius: 12px; overflow: hidden; transition: border-color 0.2s; background: var(--surface-2, #f8fafc); }
            .rename-input-wrap:focus-within { border-color: var(--accent, #2563eb); }
            .rename-input-name { flex: 1; border: none; outline: none; padding: 14px 16px; font-size: 1rem; font-weight: 500; background: transparent; color: var(--text-primary, #1a1a2e); min-width: 0; }
            .rename-input-ext { padding: 14px 16px 14px 0; font-size: 1rem; font-weight: 600; color: var(--text-secondary, #64748b); white-space: nowrap; user-select: none; background: transparent; }
            .rename-actions { display: flex; gap: 10px; margin-top: 18px; }
            .rename-dl-btn { flex: 1; padding: 14px; border: none; border-radius: 12px; font-size: 1rem; font-weight: 700; cursor: pointer; background: var(--accent, #2563eb); color: white; transition: all 0.2s; box-shadow: 0 6px 20px rgba(37,99,235,0.3); }
            .rename-cancel-btn { padding: 14px 20px; border: 2px solid var(--border, #e2e8f0); border-radius: 12px; font-size: 1rem; font-weight: 600; cursor: pointer; background: transparent; color: var(--text-primary, #1a1a2e); transition: all 0.2s; }
            @media (min-width: 600px) { .rename-sheet { border-radius: 20px; margin-bottom: 40px; } .rename-overlay { align-items: center; } }
        `;
        document.head.appendChild(style);
    },
    saveBlob(blob, filename, originalFiles = null) {
        this._injectCSS();
        const dotIdx = filename.lastIndexOf('.');
        const baseName = dotIdx > 0 ? filename.substring(0, dotIdx) : filename;
        const ext = dotIdx > 0 ? filename.substring(dotIdx) : '';
        const overlay = document.createElement('div');
        overlay.className = 'rename-overlay';
        const sheet = document.createElement('div');
        sheet.className = 'rename-sheet';
        const title = document.createElement('div');
        title.className = 'rename-sheet-title';
        title.textContent = 'Save File';
        const inputWrap = document.createElement('div');
        inputWrap.className = 'rename-input-wrap';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'rename-input-name';
        nameInput.id = 'renameInputName';
        nameInput.value = baseName;
        nameInput.spellcheck = false;
        nameInput.autocomplete = 'off';
        const extLabel = document.createElement('span');
        extLabel.className = 'rename-input-ext';
        extLabel.textContent = ext;
        inputWrap.append(nameInput, extLabel);
        const actions = document.createElement('div');
        actions.className = 'rename-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'rename-cancel-btn';
        cancelBtn.id = 'renameCancelBtn';
        cancelBtn.textContent = 'Cancel';
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'rename-dl-btn';
        dlBtn.id = 'renameDlBtn';
        dlBtn.textContent = '⬇ Download';
        actions.append(cancelBtn, dlBtn);
        sheet.append(title, inputWrap, actions);
        overlay.appendChild(sheet);
        document.body.appendChild(overlay);
        requestAnimationFrame(() => overlay.classList.add('active'));
        setTimeout(() => { nameInput.focus(); nameInput.select(); }, 350);
        const doDownload = () => {
            const finalName = (nameInput.value.trim() || baseName) + ext;
            overlay.classList.remove('active');
            setTimeout(() => { overlay.remove(); this._directSave(blob, finalName, originalFiles); }, 300);
        };
        dlBtn.addEventListener('click', doDownload);
        cancelBtn.addEventListener('click', () => { overlay.classList.remove('active'); setTimeout(() => overlay.remove(), 300); });
        nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doDownload(); });
    },
    _directSave(blob, filename, originalFiles) {
        // Force download by using octet-stream to prevent browser PDF viewer from opening it
        const downloadBlob = new Blob([blob], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(downloadBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        // Count download initiation after the user confirms the rename sheet.
        // A cancelled sheet never reaches this method; filenames stay local.
        window.OnlinePDFProAnalytics?.track('tool_download', { action: 'download' });
        PwaInstallManager.recordExportInitiated();
        // Delay cleanup to give the browser time to initiate the download
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 1000);
        HistoryDB.saveEntry(blob, filename, originalFiles).catch(() => {});
        this._showShareToast(blob, filename);
    },
    _showShareToast(blob, filename) {
        const existing = document.getElementById('shareFileToast');
        if (existing) existing.remove();
        const toast = document.createElement('div');
        toast.id = 'shareFileToast';
        toast.innerHTML = `<div style="position: fixed; bottom: 80px; left: 50%; transform: translateX(-50%) translateY(100px); background: #10b981; color: white; padding: 12px 24px; border-radius: 14px; font-weight: 600; font-size: 0.95rem; box-shadow: 0 8px 30px rgba(16,185,129,0.4); z-index: 10001; display: flex; align-items: center; gap: 12px; cursor: pointer; opacity: 0; transition: all 0.4s ease;" id="shareFileToastInner"><span>Share this file</span><button style="background: rgba(255,255,255,0.2); border: none; color: white; padding: 4px 8px; border-radius: 6px; cursor: pointer; margin-left: 8px;" id="shareToastClose">&times;</button></div>`;
        document.body.appendChild(toast);
        const inner = document.getElementById('shareFileToastInner');
        requestAnimationFrame(() => { inner.style.opacity = '1'; inner.style.transform = 'translateX(-50%) translateY(0)'; });
        inner.addEventListener('click', (e) => { if (e.target.id !== 'shareToastClose') FileSharer.share(blob, filename); });
        document.getElementById('shareToastClose').addEventListener('click', () => { toast.remove(); });
        setTimeout(() => { if (toast.parentNode) toast.remove(); }, 15000);
    }
};

// =========================================
// Utility Functions
// =========================================

const Utils = {
    formatFileSize(bytes) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    },
    getFileExtension(f) { return f.slice((f.lastIndexOf('.') - 1 >>> 0) + 2).toLowerCase(); },
    debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
};

// =========================================
// Global UI Components
// =========================================

const LoadingSpinner = {
    _el: null,
    show(m = 'Processing...') {
        if (!this._el) {
            this._el = document.createElement('div'); this._el.className = 'loading-overlay';
            this._el.innerHTML = `<div class="loading-box"><div class="loading-spinner"></div><p></p></div>`;
            document.body.appendChild(this._el);
        }
        this._el.querySelector('p').textContent = m;
        requestAnimationFrame(() => this._el.classList.add('active'));
    },
    hide() { if (this._el) this._el.classList.remove('active'); }
};

const Toast = {
    _timer: null,
    show(m, d = 3200, type = 'success') {
        let t = document.querySelector('.toast');
        if (!t) {
            t = document.createElement('div');
            document.body.appendChild(t);
        }
        t.className = 'toast' + (type === 'error' ? ' toast-error' : type === 'info' ? ' toast-info' : '');
        t.setAttribute('role', type === 'error' ? 'alert' : 'status');
        t.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
        t.textContent = m;
        if (this._timer) clearTimeout(this._timer);
        requestAnimationFrame(() => t.classList.add('show'));
        this._timer = setTimeout(() => t.classList.remove('show'), d);
    },
    error(m, d = 4500) {
        this.show(m, d, 'error');
    },
    info(m, d = 3200) {
        this.show(m, d, 'info');
    }
};

// =========================================
// Service Worker Registration
// =========================================

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => console.log('[SW] Failed:', err));
    });
}

// =========================================
// PWA Install Manager (NEW)
// =========================================

const PwaInstallManager = {
    deferredPrompt: null,
    installBanner: null,
    init() {
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault(); this.deferredPrompt = e;
            if (this.exportCount() >= 2) this.showInstallBanner();
        });
        window.addEventListener('appinstalled', () => {
            this.hideInstallBanner(); this.deferredPrompt = null;
            Analytics.track('pwa_installed');
            Toast.show('App installed successfully!');
        });
        this.checkIfInstalled();
    },
    checkIfInstalled() {
        if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) {
            document.querySelectorAll('.pwa-install-link, #pwaNavInstall').forEach(l => l.style.display = 'none');
        }
    },
    showInstallBanner() {
        // Leave the document workspace and an open checkout cart unobstructed.
        // Installation remains available through the navigation menu.
        try { if (sessionStorage.getItem('pwa-dismissed')) return; } catch { return; }
        if (this.exportCount() < 2) return;
        if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) return;
        if (document.body.classList.contains('pdf-editor-body') || document.querySelector('.cart-drawer.open')) return;
        if (this.installBanner) return;
        this.installBanner = document.createElement('div');
        this.installBanner.id = 'pwaInstallBanner';
        this.installBanner.innerHTML = `<div class="pwa-banner-content"><div class="pwa-banner-info"><img src="/logo.png" class="pwa-banner-icon" alt=""><div class="pwa-banner-text"><strong>OnlinePDFPro</strong><span>Install for quick access</span></div></div><div class="pwa-banner-actions"><button class="pwa-install-btn" id="pwaBannerInstall">Install</button><button class="pwa-close-btn" id="pwaBannerClose" aria-label="Dismiss install suggestion">&times;</button></div></div>`;
        document.body.appendChild(this.installBanner);
        this.injectBannerCSS();
        document.getElementById('pwaBannerInstall').addEventListener('click', () => this.triggerInstall());
        document.getElementById('pwaBannerClose').addEventListener('click', () => { this.hideInstallBanner(); sessionStorage.setItem('pwa-dismissed', 'true'); });
    },
    hideInstallBanner() { if (this.installBanner) { this.installBanner.classList.add('hiding'); setTimeout(() => { if (this.installBanner) { this.installBanner.remove(); this.installBanner = null; } }, 400); } },
    injectBannerCSS() {
        if (document.getElementById('pwaStyles')) return;
        const s = document.createElement('style'); s.id = 'pwaStyles';
        s.textContent = `
            #pwaInstallBanner { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); width: 95%; max-width: 400px; z-index: 9999; background: rgba(255,255,255,0.72); backdrop-filter: blur(18px) saturate(180%); -webkit-backdrop-filter: blur(18px) saturate(180%); border-radius: 16px; box-shadow: 0 8px 32px rgba(0,0,0,0.18); border: 1px solid rgba(255,255,255,0.35); animation: pwaUp 0.5s ease; padding: 10px 14px; }
            [data-theme="dark"] #pwaInstallBanner { background: rgba(30,27,22,0.78); border: 1px solid rgba(255,255,255,0.1); }
            #pwaInstallBanner.hiding { animation: pwaDown 0.4s forwards; }
            .pwa-banner-content { display: flex; align-items: center; justify-content: space-between; }
            .pwa-banner-info { display: flex; align-items: center; gap: 10px; }
            .pwa-banner-icon { width: 40px; height: 40px; border-radius: 10px; }
            .pwa-banner-text { display: flex; flex-direction: column; }
            .pwa-banner-text strong { font-size: 0.9rem; color: var(--text-primary); }
            .pwa-banner-text span { font-size: 0.75rem; color: var(--text-secondary); }
            .pwa-banner-actions { display: flex; align-items: center; gap: 6px; }
            .pwa-install-btn { background: var(--accent, #2563eb); color: white; border: none; padding: 7px 16px; border-radius: 8px; font-weight: 700; font-size: 0.82rem; cursor: pointer; }
            .pwa-close-btn { background: transparent; border: none; color: var(--text-secondary); cursor: pointer; padding: 5px; font-size: 1.1rem; }
            @keyframes pwaUp { from { transform: translateX(-50%) translateY(100px); opacity: 0; } to { transform: translateX(-50%) translateY(0); opacity: 1; } }
            @keyframes pwaDown { to { transform: translateX(-50%) translateY(100px); opacity: 0; } }
        `;
        document.head.appendChild(s);
    },
    async triggerInstall() {
        if (this.deferredPrompt) {
            this.deferredPrompt.prompt();
            const { outcome } = await this.deferredPrompt.userChoice;
            this.deferredPrompt = null; this.hideInstallBanner();
        } else { this.showInstructions(); }
    },
    showInstructions() {
        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
        const steps = isIOS ? `<li>Tap <strong>Share</strong> ⎋</li><li>Tap <strong>Add to Home Screen</strong> ⊞</li>` : `<li>Tap <strong>Menu</strong> ⋮</li><li>Tap <strong>Install App</strong></li>`;
        const div = document.createElement('div');
        div.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:10005;display:flex;align-items:center;justify-content:center;';
        div.innerHTML = `<div style="background:var(--surface-1);padding:30px;border-radius:20px;max-width:350px;width:90%;"><h3>Install App</h3><ol style="line-height:2">${steps}</ol><button id="pwaCloseIns" style="width:100%;padding:12px;background:var(--accent);color:white;border:none;border-radius:10px;margin-top:20px;cursor:pointer">Got it!</button></div>`;
        document.body.appendChild(div);
        document.getElementById('pwaCloseIns').onclick = () => div.remove();
    },
    exportCount() {
        try { return Number.parseInt(localStorage.getItem('onlinepdfpro-export-initiations') || '0', 10) || 0; }
        catch { return 0; }
    },
    recordExportInitiated() {
        try {
            const count = this.exportCount() + 1;
            localStorage.setItem('onlinepdfpro-export-initiations', String(count));
            if (count === 2 && this.deferredPrompt) setTimeout(() => this.showInstallBanner(), 1200);
        } catch { /* An optional install hint must never interrupt a download. */ }
    }
};
PwaInstallManager.init();
function triggerPwaInstall(e) { if (e) e.preventDefault(); PwaInstallManager.triggerInstall(); }

// =========================================
// Language Selector (IMPROVED)
// =========================================

const LanguageSelector = {
    init() { /* Removed — no translated pages available */ }
};

// =========================================
// Feedback Handler
// =========================================

const FeedbackHandler = {
    init() {
        const btns = document.querySelectorAll('.feedback-widget');
        btns.forEach(b => b.onclick = () => this.open());
    },
    open() {
        const target = 'support@onlinepdfpro.com';
        const div = document.createElement('div'); div.className = 'feedback-overlay active';
        const modal = document.createElement('div');
        modal.className = 'feedback-modal';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'feedback-close';
        close.setAttribute('aria-label', 'Close feedback form');
        close.textContent = '×';
        const heading = document.createElement('h3');
        heading.textContent = 'Send Feedback';
        const form = document.createElement('form');
        form.action = `https://formsubmit.co/${target}`;
        form.method = 'POST';
        const next = document.createElement('input');
        next.type = 'hidden'; next.name = '_next'; next.value = window.location.href;
        const name = document.createElement('input');
        name.type = 'text'; name.name = 'name'; name.placeholder = 'Name';
        const email = document.createElement('input');
        email.type = 'email'; email.name = 'email'; email.placeholder = 'Email';
        const message = document.createElement('textarea');
        message.name = 'message'; message.placeholder = 'Message'; message.required = true;
        const submit = document.createElement('button');
        submit.type = 'submit'; submit.className = 'feedback-submit'; submit.textContent = 'Send';
        form.append(next, name, email, message, submit);
        modal.append(close, heading, form);
        div.appendChild(modal);
        document.body.appendChild(div);
        close.onclick = () => div.remove();
        div.onclick = (e) => { if (e.target === div) div.remove(); };
    }
};

// =========================================
// DOM Initialization
// =========================================

document.addEventListener('DOMContentLoaded', () => {
    ThemeManager.init();
    MobileMenu.init();
    ProcessingInfo.init();
    AccessibilityEnhancements.init();
    LanguageSelector.init();
    FeedbackHandler.init();
    RecentlyUsedUI.render();
    ToolRegistryUI.init();
    ToolReset.init();

    // Set page body class based on path for CSS overrides
    const filename = window.location.pathname.split('/').pop().replace('.html', '') || 'index';
    document.body.classList.add('page-' + filename);

    // Auto-track tool
    const toolPage = document.querySelector('.tool-page');
    if (toolPage) {
        const t = document.querySelector('.tool-title');
        if (t) {
            const name = t.textContent.split('—')[0].trim();
            const id = window.location.pathname.split('/').pop().replace('.html', '');
            RecentlyUsed.add(id, name);
        }
    }
});

// =========================================
// UI Renderers & Tools
// =========================================

// The directory and sitemap are rendered from the same registry exposed at
// /tool-registry.json. Tool pages use that registry for related-tool links so
// additions do not require editing dozens of duplicated HTML files.
const ToolRegistryUI = {
    async init() {
        try {
            const response = await fetch('/tool-registry.json', { credentials: 'same-origin', cache: 'default' });
            if (!response.ok) return;
            const registry = await response.json();
            if (!registry || !Array.isArray(registry.tools)) return;
            this.registry = registry;
            this.renderNavigation(registry);
            this.renderRelated(registry);
        } catch (error) {
            // Related links are progressive enhancement; a blocked/offline
            // registry must never prevent a tool from working.
            console.warn('[ToolRegistry] unavailable', error);
        }
    },

    currentPath() {
        const pathname = window.location.pathname.replace(/\\/g, '/');
        const normalized = pathname.length > 1 ? pathname.replace(/\.html$/, '').replace(/\/$/, '') : pathname;
        return normalized || '/';
    },

    renderNavigation(registry) {
        const count = registry.tools.length;
        document.querySelectorAll('a.nav-link').forEach(link => {
            const href = link.getAttribute('href') || '';
            if (!/\/tools(?:\.html)?(?:[?#]|$)/.test(href)) return;
            link.dataset.toolCount = String(count);
            link.setAttribute('aria-label', `PDF Tools directory (${count} tools)`);
        });
    },

    renderRelated(registry) {
        const currentPath = this.currentPath();
        const current = registry.tools.find(tool => tool && tool.href === currentPath);
        if (!current) return;

        const target = document.querySelector('[data-related-tools]') || document.querySelector('main.tool-page') || document.querySelector('main#main');
        if (!target || target.querySelector('[data-generated-related-tools]')) return;

        const sameCategory = registry.tools.filter(tool => tool && tool.href !== current.href && tool.category === current.category);
        const fallback = registry.tools.filter(tool => tool && tool.href !== current.href && tool.category !== current.category);
        const related = [...sameCategory, ...fallback].slice(0, 3);
        if (!related.length) return;

        const section = document.createElement('section');
        section.className = 'related-tools';
        section.dataset.generatedRelatedTools = 'true';
        section.setAttribute('aria-labelledby', 'relatedToolsHeading');

        const heading = document.createElement('h2');
        heading.id = 'relatedToolsHeading';
        heading.textContent = 'Related tools';
        section.appendChild(heading);

        const grid = document.createElement('div');
        grid.className = 'related-tools-grid';
        related.forEach(tool => {
            const link = document.createElement('a');
            link.className = 'related-tool-card';
            link.href = tool.href;
            const title = document.createElement('h3');
            title.textContent = String(tool.name || 'Tool');
            const description = document.createElement('p');
            description.textContent = String(tool.desc || 'Open this tool');
            link.append(title, description);
            grid.appendChild(link);
        });
        section.appendChild(grid);
        target.appendChild(section);
    }
};

const RecentlyUsedUI = {
    render() {
        const target = document.getElementById('recentlyUsedTools') || document.querySelector('.recently-used-placeholder');
        if (!target) return;
        const recent = RecentlyUsed.get();
        if (recent.length === 0) return;
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;';
        recent.forEach(item => {
            const id = typeof item?.id === 'string' && /^[a-z0-9-]+$/i.test(item.id) ? item.id : null;
            if (!id) return;
            const link = document.createElement('a');
            link.href = `/tools/${id}`;
            link.style.cssText = 'padding:10px 15px;background:var(--surface-1);border:1px solid var(--border);border-radius:10px;text-decoration:none;color:var(--text-primary);font-size:14px;font-weight:600;';
            link.textContent = String(item.name || id);
            wrap.appendChild(link);
        });
        target.replaceChildren(wrap);
    }
};

const ToolReset = {
    init() {
        if (!document.querySelector('.tool-page')) return;
        window.onpopstate = (e) => { if (e.state && e.state.snapshot) this._restore(e.state.snapshot); };
    },
    pushStep() { history.pushState({ snapshot: this._take() }, ''); },
    _take() {
        const snap = {};
        document.querySelectorAll('.tool-page [id]').forEach(el => snap[el.id] = el.style.display);
        return snap;
    },
    _restore(snap) {
        Object.keys(snap).forEach(id => { const el = document.getElementById(id); if (el) el.style.display = snap[id]; });
    }
};

const Analytics = {
    track(name, p = {}) { if (typeof gtag === 'function') gtag('event', name, p); console.log('[Analytics]', name, p); },
    trackTool(n) { this.track('tool_use', { name: n }); }
};

const FileSharer = {
    share(blob, filename) {
        const file = new File([blob], filename, { type: blob.type });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            navigator.share({ files: [file], title: filename }).catch(() => Downloader._directSave(blob, filename));
        } else { Downloader._directSave(blob, filename); }
    }
};

// =========================================
// Exports
// =========================================

const _exports = {
    ThemeManager, MobileMenu, LanguageSelector, FileUploader, ProcessingInfo, AccessibilityEnhancements, ProgressHandler, RecentlyUsed, RecentlyUsedUI, AutoClear, Downloader, Utils, LoadingSpinner, Toast, Analytics, ToolReset, FileSharer, HistoryDB, PwaInstallManager
};
window.OnlinePDFPro = _exports;
window.DocTools = _exports;

FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    ENVIRONMENT=production \
    PORT=7860 \
    HOME=/home/user \
    TMPDIR=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    XDG_CONFIG_HOME=/tmp/.config

# Install Python 3.11 + LibreOffice Writer + UNO bridge + Microsoft-compatible fonts.
# Using Debian's system python3 + venv (--system-site-packages) ensures python3-uno
# (pyuno.so) matches the exact Python ABI used by uvicorn and unoserver.
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        fontconfig \
        libreoffice-writer \
        python3 \
        python3-pip \
        python3-uno \
        python3-venv \
        fonts-liberation \
        fonts-liberation2 \
        fonts-dejavu-core \
        fonts-noto-core \
        fonts-noto-cjk \
        fonts-stix \
        fonts-crosextra-carlito \
        fonts-crosextra-caladea \
    && sed -i 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && echo 'ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true' | debconf-set-selections \
    && apt-get install -y --no-install-recommends ttf-mscorefonts-installer \
    && fc-cache -f \
    && fc-match -f '%{family}' Arial | grep -qi 'Arial' \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv --system-site-packages /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /app

COPY fonts.conf /etc/fonts/conf.d/99-onlinepdfpro-fonts.conf
RUN fc-cache -f && fc-match -f '%{family}' ArialMT | grep -qi 'Arial'

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r /app/requirements.txt

COPY pdf_worker.py ocr_pipeline.py ocr_worker.py app.py /app/

RUN useradd -m -u 1000 user \
    && chown -R user:user /app

USER user

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD sh -c 'curl -fsS "http://127.0.0.1:${PORT:-7860}/health" || exit 1'

CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-7860} --workers 1 --timeout-keep-alive 65 --limit-concurrency 64"]

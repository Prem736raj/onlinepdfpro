#!/usr/bin/env bash
# Restore the approved Cloudflare connector when this Studio resumes.
set -euo pipefail

deployment_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repository_dir="$(cd -- "$deployment_dir/../.." && pwd)"
state_dir="${CONVERTER_STATE_DIR:-$repository_dir/.audit/lightning}"
env_file="$state_dir/tunnel.env"
image_name='cloudflare/cloudflared@sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254'
archive_file="$state_dir/cloudflared-2026.12.0.tar"
container_name='onlinepdfpro-tunnel'

if [[ ! -s "$env_file" ]] || ! grep -Eq '^TUNNEL_TOKEN=.{32,}$' "$env_file"; then
    echo 'Missing private tunnel.env with the approved TUNNEL_TOKEN.' >&2
    exit 1
fi
chmod 600 "$env_file"
if ! docker image inspect "$image_name" >/dev/null 2>&1; then
    if [[ -s "$archive_file" ]]; then
        docker image load --input "$archive_file"
    fi
    if ! docker image inspect "$image_name" >/dev/null 2>&1; then
        docker pull "$image_name"
    fi
fi
if [[ ! -s "$archive_file" ]]; then
    docker image save --output "$archive_file.part" "$image_name"
    mv -- "$archive_file.part" "$archive_file"
fi

if docker container inspect "$container_name" >/dev/null 2>&1; then
    owner="$(docker inspect --format '{{ index .Config.Labels "com.onlinepdfpro.service" }}' "$container_name")"
    if [[ "$owner" != 'tunnel' ]]; then
        echo 'Tunnel container name is used by an unmanaged container.' >&2
        exit 1
    fi
    docker start "$container_name" >/dev/null
else
    docker run --detach --name "$container_name" \
        --label com.onlinepdfpro.service=tunnel --restart unless-stopped \
        --network host --cap-drop ALL --security-opt no-new-privileges \
        --env-file "$env_file" --log-opt max-size=10m --log-opt max-file=3 \
        "$image_name" tunnel --no-autoupdate run >/dev/null
fi

for attempt in {1..60}; do
    if curl --fail --silent --max-time 5 https://converter-origin.onlinepdfpro.com/health \
        | python3 -c 'import json,sys; h=json.load(sys.stdin); assert h["auth_configured"] and h["pdf_to_word_pool"]["ready"] >= 1 and h["word_to_pdf_pool"]["ready"] >= 1' 2>/dev/null; then
        echo 'Cloudflare public converter origin is ready.'
        exit 0
    fi
    sleep 2
done
echo 'Public origin did not become ready. Inspect docker logs onlinepdfpro-tunnel.' >&2
exit 1

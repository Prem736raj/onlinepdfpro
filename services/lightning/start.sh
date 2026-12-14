#!/usr/bin/env bash
# Run the shared converter inside a free Lightning CPU Studio.
set -euo pipefail

deployment_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repository_dir="$(cd -- "$deployment_dir/../.." && pwd)"
state_dir="${CONVERTER_STATE_DIR:-$repository_dir/.audit/lightning}"
env_file="${CONVERTER_ENV_FILE:-$state_dir/converter.env}"
container_name="onlinepdfpro-converter"
revision="$(git -C "$repository_dir" rev-parse --short=12 HEAD)"
engine_revision="$(git -C "$repository_dir" rev-parse --short=12 HEAD:services/hf-space)"
image_name="onlinepdfpro-converter:$engine_revision"
base_image="$image_name"
ocr_enabled="${CONVERTER_OCR_ENABLED:-1}"
if [[ "$ocr_enabled" == '1' ]]; then
    image_name="onlinepdfpro-converter-ocr:$engine_revision"
fi
archive_file="$state_dir/${image_name/:/-}.tar"

mkdir -p -- "$state_dir"
chmod 700 "$state_dir"
if [[ ! -s "$env_file" ]]; then
    echo "Missing converter environment file: $env_file" >&2
    echo 'Set CONVERSION_API_TOKEN in that private file before starting.' >&2
    exit 1
fi
chmod 600 "$env_file"
if ! grep -Eq '^(CONVERSION_API_TOKEN|MODAL_API_TOKEN)=.{32,}$' "$env_file"; then
    echo 'A bearer token of at least 32 characters is required.' >&2
    exit 1
fi

docker info >/dev/null
if ! docker image inspect "$image_name" >/dev/null 2>&1; then
    if [[ -s "$archive_file" ]]; then
        docker image load --input "$archive_file"
    else
        docker build --tag "$base_image" "$repository_dir/services/hf-space"
        if [[ "$ocr_enabled" == '1' ]]; then
            docker build --file "$repository_dir/services/hf-space/Dockerfile.ocr" \
                --build-arg "CONVERTER_BASE_IMAGE=$base_image" \
                --tag "$image_name" "$repository_dir/services/hf-space"
        fi
    fi
fi

# Lightning does not retain Docker's image cache across machine restarts.
# Save an archive even when the first image was built manually for verification.
if [[ ! -s "$archive_file" ]]; then
    docker image save --output "$archive_file.part" "$image_name"
    mv -- "$archive_file.part" "$archive_file"
fi

if docker container inspect "$container_name" >/dev/null 2>&1; then
    owner="$(docker inspect --format '{{ index .Config.Labels "com.onlinepdfpro.service" }}' "$container_name")"
    if [[ "$owner" != 'converter' ]]; then
        echo 'Container name is already used by an unmanaged container.' >&2
        exit 1
    fi
    existing_image="$(docker inspect --format '{{.Config.Image}}' "$container_name")"
    if [[ "$existing_image" == "$image_name" ]]; then
        docker start "$container_name" >/dev/null
    else
        docker stop --time 15 "$container_name" >/dev/null
        docker rm "$container_name" >/dev/null
    fi
fi

if ! docker container inspect "$container_name" >/dev/null 2>&1; then
    docker run --detach \
        --name "$container_name" \
        --label com.onlinepdfpro.service=converter \
        --label "com.onlinepdfpro.revision=$revision" \
        --restart unless-stopped \
        --memory 8g --cpus 3 --pids-limit 512 \
        --cap-drop ALL --security-opt no-new-privileges \
        --publish 127.0.0.1:7860:7860 \
        --env-file "$env_file" \
        --env ENVIRONMENT=production \
        --env UNO_WORKERS=1 --env PDF_WORKERS=1 \
        --env MAX_ACTIVE_CONVERSIONS=2 --env MAX_QUEUED_JOBS=10 \
        --env QUEUE_WAIT_SECS=30 --env CONVERT_TIMEOUT_SECS=90 \
        --log-opt max-size=10m --log-opt max-file=3 \
        "$image_name" >/dev/null
fi

for attempt in {1..120}; do
    if curl --fail --silent --max-time 3 http://127.0.0.1:7860/health \
        | python3 -c 'import json,sys; h=json.load(sys.stdin); assert h["auth_configured"] and h["pdf_to_word_pool"]["ready"] >= 1 and h["word_to_pdf_pool"]["ready"] >= 1' 2>/dev/null; then
        echo "Converter is ready on port 7860 (revision $revision)."
        bash "$deployment_dir/tunnel.sh"
        exit 0
    fi
    sleep 2
done
echo 'Converter did not become ready. Inspect docker logs onlinepdfpro-converter.' >&2
exit 1

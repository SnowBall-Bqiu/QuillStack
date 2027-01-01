FROM node:22-bookworm-slim AS deps
WORKDIR /project
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-fund --no-audit
COPY next.config.ts eslint.config.mjs postcss.config.mjs tailwind.config.ts tsconfig.json ./
COPY src/ src/
COPY scripts/build.mjs scripts/cms-output.mjs scripts/stage-release.mjs scripts/

FROM deps AS build-cms
COPY cms-web/ cms-web/
COPY services/cms/src/document.rs services/cms/src/document.rs
RUN npm run build -- --target=cms

FROM deps AS build-template
COPY LICENSE next-env.d.ts ./
COPY scripts/ scripts/
RUN npm run build:template

FROM rust:1.96-bookworm AS build-api
WORKDIR /build
COPY services/cms/Cargo.toml services/cms/Cargo.lock ./
COPY services/cms/src/ src/
# Rebuild this crate even when a restored source archive has older file times.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target,sharing=locked \
    cargo clean --release --locked -p quillstack-cms \
    && cargo build --release --locked && cp target/release/quillstack-cms /quillstack-cms

FROM node:22-bookworm-slim AS chinese-font
ADD --checksum=sha256:239163df984eea5c9da3b551aee374936222cdbd67f1a1be3cdcf3d76143ad66 https://deb.debian.org/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-3.1_all.deb /tmp/font.deb
RUN dpkg-deb -x /tmp/font.deb /

# The Rust server owns every public route and the matching frontend assets.
FROM debian:bookworm-slim AS cms
RUN mkdir -p /data && chown 10001:10001 /data
COPY --from=build-api /quillstack-cms /opt/quillstack/bin/quillstack-cms
COPY --chmod=755 deploy/cms-entrypoint.sh /usr/local/bin/quillstack-cms
COPY --from=build-cms /project/dist/cms/ /opt/quillstack/web/
COPY --from=build-template /project/_qs/template.zip /opt/quillstack/template.zip
COPY --from=chinese-font /usr/share/fonts/truetype/wqy/wqy-microhei.ttc /opt/quillstack/fonts/wqy-microhei.ttc
COPY --from=chinese-font /usr/share/doc/fonts-wqy-microhei/copyright /opt/quillstack/fonts/COPYRIGHT
ENV DATABASE_URL=sqlite:///data/cms.db?mode=rwc CMS_MEDIA_DIR=/data/media \
    CMS_BIND=0.0.0.0:9100 CMS_WEB_DIR=/opt/quillstack/web \
    CMS_TEMPLATE_FILE=/opt/quillstack/template.zip CMS_SEED_CONTENT=false
WORKDIR /opt/quillstack
EXPOSE 9100
STOPSIGNAL SIGINT
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=10 \
  CMD ["/bin/bash", "-ec", "exec 3<>/dev/tcp/127.0.0.1/9100; printf 'GET /healthz HTTP/1.0\\r\\nHost: localhost\\r\\n\\r\\n' >&3; grep -Eq '^HTTP/[0-9.]+ 200 ' <&3"]
ENTRYPOINT ["/usr/local/bin/quillstack-cms"]

FROM deps AS build-static
ENV QS_OFFLINE_OG=1
COPY --from=chinese-font /usr/share/fonts/truetype/wqy/ /usr/share/fonts/truetype/wqy/
ENV FONTCONFIG_FILE=/project/fonts.conf
RUN printf '%s\n' '<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/font-cache</cachedir></fontconfig>' > "$FONTCONFIG_FILE"
COPY scripts/ scripts/
COPY content/ content/
RUN --mount=type=bind,source=.,target=/source mkdir -p public && if [ -d /source/public ]; then cp -R /source/public/. public/; fi
RUN npm run build

FROM nginx:1.28-alpine AS static
COPY deploy/static.conf /etc/nginx/conf.d/default.conf
COPY --from=build-static /project/out/ /usr/share/nginx/html/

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

FROM nginx:1.28-alpine AS cms
COPY deploy/cms.conf /etc/nginx/conf.d/default.conf
COPY --from=build-cms /project/dist/cms/ /usr/share/nginx/html/

FROM deps AS build-template
COPY LICENSE next-env.d.ts ./
COPY scripts/ scripts/
RUN npm run build:template

FROM nginx:1.28-alpine AS template
COPY --from=build-template /project/_qs/template.zip /opt/template.zip
WORKDIR /templates
# Readers may still have the previous ZIP open during an upgrade. Stage the
# copy on the target volume, grant the API user read access, then swap it.
ENTRYPOINT ["/bin/sh", "-ec", "tmp=$(mktemp .template.XXXXXX); trap 'rm -f \"$tmp\"' EXIT; test -s \"$1\"; cp \"$1\" \"$tmp\"; cmp \"$1\" \"$tmp\"; chmod 0644 \"$tmp\"; test ! -d template.zip; mv -f \"$tmp\" template.zip", "install-template", "/opt/template.zip"]

FROM node:22-bookworm-slim AS chinese-font
ADD --checksum=sha256:239163df984eea5c9da3b551aee374936222cdbd67f1a1be3cdcf3d76143ad66 https://deb.debian.org/debian/pool/main/f/fonts-wqy-microhei/fonts-wqy-microhei_0.2.0-beta-3.1_all.deb /tmp/font.deb
RUN dpkg-deb -x /tmp/font.deb /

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

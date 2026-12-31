FROM rust:1.96-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
# A restored archive may have older mtimes than the cached Rust binary.
# Keep dependency builds, but rebuild this crate and copy it under one lock.
RUN --mount=type=bind,target=/context \
    --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target,sharing=locked \
    if [ -d /context/target/docker-registry ]; then \
        cp -r /context/target/docker-registry/. /usr/local/cargo/registry/; \
    fi && cargo clean --release --locked -p quillstack-cms \
    && cargo build --release --locked && cp target/release/quillstack-cms /quillstack-cms

FROM debian:bookworm-slim
RUN mkdir -p /data/media && chown -R 10001:10001 /data
COPY --from=build /quillstack-cms /usr/local/bin/quillstack-cms
WORKDIR /data
USER 10001:10001
ENV DATABASE_URL=sqlite:///data/cms.db?mode=rwc CMS_MEDIA_DIR=/data/media CMS_BIND=0.0.0.0:8787
EXPOSE 8787
ENTRYPOINT ["quillstack-cms"]

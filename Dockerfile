# syntax=docker/dockerfile:1
FROM rust:1.100-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY plugins/symbia ./plugins/symbia

FROM build AS services
RUN cargo build --locked --release -p symbia-server -p symbia-worker -p symbia-mcp

FROM build AS gpui
RUN rustup target add wasm32-unknown-unknown && \
    version="$(awk '/^name = "wasm-bindgen"$/ {getline; gsub(/"/,"",$3); print $3; exit}' Cargo.lock)" && \
    cargo install --locked wasm-bindgen-cli --version "$version" && \
    cargo run --locked --release -p xtask -- web

FROM rust:1.100-bookworm AS codec
COPY scripts/libvips-linux.sh /tmp/
RUN sh /tmp/libvips-linux.sh /codec

FROM debian:bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libstdc++6 && \
    rm -rf /var/lib/apt/lists/* && useradd --system --create-home symbia
ENV SYMBIA_ENV=production PORT=3000 SYMBIA_GPUI=on
COPY --from=services /app/target/release/symbia-server /app/target/release/symbia-worker /app/target/release/symbia-mcp /usr/local/bin/
COPY --from=codec /codec /opt/symbia/codec
COPY --from=gpui /app/target/gpui-web ./target/gpui-web
COPY LICENSE ./
USER symbia
EXPOSE 3000
CMD ["symbia-server"]

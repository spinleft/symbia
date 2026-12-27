# syntax=docker/dockerfile:1
FROM rust:1.100-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY plugins/symbia ./plugins/symbia
COPY apps/symbia/modules ./apps/symbia/modules

FROM build AS services
RUN cargo build --locked --release -p symbia-server -p symbia-worker -p symbia-mcp

# NSH's Linux CLI requires glibc 2.39. Only its static output enters the runtime.
FROM debian:trixie-slim AS frontend
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libgcc-s1
COPY scripts/nsh-linux.sh /tmp/
RUN sh /tmp/nsh-linux.sh /opt/sdk web
COPY apps/symbia ./apps/symbia
RUN /opt/sdk/nsh/bin/nsh package --target web apps/symbia -o /bundle --offline && \
    test -s /bundle/Symbia/index.html && test -s apps/symbia/editor/index.html

FROM rust:1.100-bookworm AS codec
COPY scripts/libvips-linux.sh /tmp/
RUN sh /tmp/libvips-linux.sh /codec

FROM debian:bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libstdc++6 && \
    rm -rf /var/lib/apt/lists/* && useradd --system --create-home symbia
ENV SYMBIA_ENV=production PORT=3000
COPY --from=services /app/target/release/symbia-server /app/target/release/symbia-worker /app/target/release/symbia-mcp /usr/local/bin/
COPY --from=codec /codec /opt/symbia/codec
COPY --from=frontend /bundle/Symbia ./target/nsh-web
COPY --from=frontend /app/apps/symbia/editor ./apps/symbia/editor
COPY LICENSE ./
USER symbia
EXPOSE 3000
CMD ["symbia-server"]

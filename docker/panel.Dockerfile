# syntax=docker/dockerfile:1
# Web UI, built once and served by the panel binary.
FROM node:24-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# Static musl build of smartdns-panel.
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p smartdns-panel \
 && cp target/release/smartdns-panel /smartdns-panel

FROM alpine:3
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /smartdns-panel /usr/local/bin/smartdns-panel
COPY --from=web /web/dist /usr/share/smartdns-panel/web
ENV PANEL_WEB_DIR=/usr/share/smartdns-panel/web
EXPOSE 8000/tcp
ENTRYPOINT ["smartdns-panel"]
CMD ["serve"]

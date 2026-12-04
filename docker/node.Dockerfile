# syntax=docker/dockerfile:1
# Static musl build of smartdns-node.
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p smartdns-node \
 && cp target/release/smartdns-node /smartdns-node

FROM alpine:3
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /smartdns-node /usr/local/bin/smartdns-node
VOLUME /var/lib/smartdns-node
ENV SMARTDNS_DATA_DIR=/var/lib/smartdns-node
# 53/udp+tcp DNS, 80+443 relay, 62051 node API (panel only)
EXPOSE 53/udp 53/tcp 80/tcp 443/tcp 62051/tcp
ENTRYPOINT ["smartdns-node"]
CMD ["run"]

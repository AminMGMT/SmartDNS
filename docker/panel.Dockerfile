# syntax=docker/dockerfile:1
# Static musl build of smartdns-panel.
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p smartdns-panel \
 && cp target/release/smartdns-panel /smartdns-panel

FROM alpine:3
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /smartdns-panel /usr/local/bin/smartdns-panel
EXPOSE 8000/tcp
ENTRYPOINT ["smartdns-panel"]
CMD ["serve"]

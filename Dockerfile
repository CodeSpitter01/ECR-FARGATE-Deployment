# Stage 1: Build static Go binary
FROM golang:1.27-alpine AS builder
WORKDIR /src

# Copy source (static/* is embedded via //go:embed)
COPY . .

# Initialize go.mod if missing, then build a static stripped binary
RUN if [ ! -f go.mod ]; then go mod init wager; fi && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/wager .

# Stage 2: Minimal runtime image
FROM alpine:3.25
# Keep the Alpine 3.25 BusyBox packages on the fixed build reported by Trivy.
RUN apk add --no-cache \
      busybox=1.38.0-r13 \
      busybox-binsh=1.38.0-r13 \
      ssl_client=1.38.0-r13 && \
    adduser -D -H -u 10001 wager && \
    mkdir -p /data && \
    chown wager:wager /data

COPY --from=builder /out/wager /usr/local/bin/wager

ENV PORT=8080 \
    DATA_PATH=/data/store.json

VOLUME ["/data"]
EXPOSE 8080
USER 10001

# Use GET (-O /dev/null), not --spider (HEAD), because /api/auth/me only accepts GET
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD ["sh", "-c", "wget -q -O /dev/null \"http://127.0.0.1:${PORT}/api/auth/me\" || exit 1"]

ENTRYPOINT ["/usr/local/bin/wager"]

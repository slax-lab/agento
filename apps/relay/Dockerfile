FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /relay . && mkdir /data

FROM scratch
COPY --from=build /relay /relay
COPY --from=build --chown=65532:65532 /data /data
USER 65532:65532
ENV RELAY_LISTEN=0.0.0.0:8787 RELAY_STATE_FILE=/data/relay.json
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD ["/relay", "healthcheck"]
ENTRYPOINT ["/relay"]

FROM golang:1.27.5 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN for i in 1 2 3; do go mod download && exit 0; echo "go mod download failed (attempt $i/3)" >&2; [ "$i" -lt 3 ] && sleep $((i * 5)); done; exit 1
COPY . .
RUN CGO_ENABLED=0 go build -o /oidc-provider ./test/oidc-provider
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /oidc-provider /oidc-provider
ENTRYPOINT ["/oidc-provider"]

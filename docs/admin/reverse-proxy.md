# Put Tendo behind a reverse proxy

A reverse proxy gives Tendo an HTTPS address, so that phones and other computers can use it safely. This guide adds Caddy, Nginx or Traefik as a third container next to Tendo.

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`.

## Before you start

You need:

- a running Tendo, [installed](install.md) with Docker Compose;
- a host name of its own, such as `tendo.example.com`, that points to this machine. Tendo works at the root of a domain or subdomain, not under a path such as `example.com/tendo`;
- a certificate for that name and its private key, as PEM files. The examples do not request certificates for you;
- port 443 free on this machine.

Keep `TENDO_HOST_IP=127.0.0.1`, so that nobody can reach the app without the proxy.

**Run the proxy as a container on Tendo's Docker network, as shown here.** A proxy installed directly on the host reaches Tendo through Docker's gateway address. That address must not be trusted, because other connections share it, so Tendo answers such a proxy with 421.

## Set up the proxy

1. Set your host name and download the example of the release you run:

   ```sh
   host=tendo.example.com
   version=$(grep '^TENDO_VERSION=' .env | cut -d= -f2- | cut -d@ -f1)
   examples="https://raw.githubusercontent.com/bigtcze/tendo/$version/deploy/reverse-proxy"
   ```

   `TENDO_VERSION` must be an exact release such as `v5.4.0`. If it is `latest` or `v5`, first [pin the version you run now](update.md#pin-the-version-you-run-now); do not enter a newer one. Then run the line for your proxy:

   ```sh
   curl -fsSLO "$examples/Caddyfile"
   ```

   ```sh
   curl -fsSLO "$examples/nginx.conf"
   ```

   ```sh
   curl -fsSLO "$examples/traefik.yml" && curl -fsSLO "$examples/traefik-dynamic.yml"
   ```

2. Replace the example host name `tendo.test` with yours, again only for your proxy:

   ```sh
   sed -i "s/tendo\.test/$host/g" Caddyfile
   ```

   ```sh
   sed -i "s/tendo\.test/$host/g" nginx.conf
   ```

   ```sh
   sed -i "s/tendo\.test/$host/g" traefik-dynamic.yml
   ```

3. Put the certificate, with its full chain, and the key into a `certs` directory, under the names the configuration now expects. Replace the two `/path/to` paths:

   ```sh
   mkdir -m 700 certs
   cp /path/to/fullchain.pem "certs/$host.crt"
   cp /path/to/privkey.pem "certs/$host.key"
   ```

4. Create `compose.override.yaml`. It adds the proxy and a separate network on which both containers have fixed addresses:

   ```yaml
   services:
     app:
       networks:
         default:
         proxy:
           ipv4_address: 172.29.10.20
     proxy:
       image: caddy:2.11.9-alpine
       restart: unless-stopped
       depends_on:
         app:
           condition: service_healthy
       ports:
         - "443:443"
       volumes:
         - ./certs:/certs:ro
         - ./Caddyfile:/etc/caddy/Caddyfile:ro
       networks:
         proxy:
           ipv4_address: 172.29.10.10
   networks:
     proxy:
       ipam:
         config:
           - subnet: 172.29.10.0/24
   ```

   For Nginx or Traefik, replace the image and the configuration line under `volumes`:

   | Proxy | `image` | Configuration under `volumes` |
   | --- | --- | --- |
   | Caddy | `caddy:2.11.9-alpine` | `./Caddyfile:/etc/caddy/Caddyfile:ro` |
   | Nginx | `nginx:1.30.9-alpine` | `./nginx.conf:/etc/nginx/nginx.conf:ro` |
   | Traefik | `traefik:v3.8.2` | `./traefik.yml:/etc/traefik/traefik.yml:ro` and `./traefik-dynamic.yml:/etc/traefik/dynamic.yml:ro` |

   These are the versions the examples are tested with. If `172.29.10.0/24` is already used on your network, choose another private range and change all three addresses and the next step. If `.env` sets `COMPOSE_FILE`, add `:compose.override.yaml` to that line.

5. Tell Tendo its public address and the address of the proxy, in `.env`:

   ```text
   TENDO_PUBLIC_URL=https://tendo.example.com
   TENDO_TRUSTED_PROXY_CIDRS=172.29.10.10/32
   ```

6. Start everything:

   ```sh
   docker compose up -d --wait
   ```

If you use OIDC, the callback address changes together with `TENDO_PUBLIC_URL`; [register the new one](oidc.md#set-up-any-provider) at the provider.

## Check it

1. Run this on another device or on this machine. It must print `401`, because you are not signed in:

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' https://tendo.example.com/api/v1/session
   ```

   - `421`: `TENDO_PUBLIC_URL` or `TENDO_TRUSTED_PROXY_CIDRS` does not match; see [troubleshooting](troubleshooting.md#the-page-does-not-open). Do not use `/health/ready` for this check: it answers 200 even when these settings are wrong.
   - `502` or `504`: the proxy cannot reach the app. Check `docker compose ps`.
   - A certificate error: the certificate does not fit the host name, or its chain is incomplete.

2. Open the address in a browser and sign in.
3. Check from another device that `http://<address of this machine>:8080` does **not** open.

To use a renewed certificate, replace the files in `certs` and run `docker compose restart proxy`.

## Trust boundary

Tendo accepts the public address and the client address only from a proxy listed in `TENDO_TRUSTED_PROXY_CIDRS`. Anyone who can connect from a listed address can forge both, so:

- List only the proxy's own address, as `/32` (IPv4) or `/128` (IPv6). Never list your home network, a client network, a whole Docker default range, or Docker's gateway address.
- Keep other containers off the `proxy` network. The proxy is not on the network with PostgreSQL and must not be.
- Never publish a PostgreSQL port.
- Do not put a second proxy between this one and Tendo.

If you write your own configuration, the proxy must:

- remove the client's `Forwarded` header;
- **replace**, not extend, `X-Forwarded-Proto` with `https` and `X-Forwarded-Host` with your public host name, including the port if it is not 443;
- replace `X-Forwarded-For` with the client's address, or remove it;
- pass `Origin`, `Authorization` and `Set-Cookie` through unchanged;
- forward every path, including `/api/`, `/mcp`, `/oauth/` and `/.well-known/`.

Tendo rejects requests with duplicate, chained or conflicting forwarded headers.

## About the examples

- **Logs.** None of the examples writes access logs, because addresses can contain private query strings. The Nginx example also switches off its error log. To find a problem in Nginx, change `error_log /dev/null;` to `error_log stderr;` for a short time.
- **Unknown host names.** Caddy and Nginx answer 421, Traefik answers 404.
- **Another port than 443.** The examples are not made or tested for it. You would have to change the published port, the forwarded host including the port, and `TENDO_PUBLIC_URL`.
- **A proxy on another machine.** Not covered by the examples. Tendo's port must then be reachable from that machine; read [the risks](configuration.md#make-the-app-port-reachable-from-other-devices), trust only that machine's address, and encrypt the connection as described below.
- **A proxy with its own login page.** Not tested. It must let signed-in browsers load `/manifest.webmanifest` without a redirect to its login page.

## Verify the app over HTTPS (upstream TLS)

This optional step encrypts the connection between the proxy and Tendo. First do steps 1 to 3 of [Serve HTTPS between the proxy and Tendo](configuration.md#serve-https-between-the-proxy-and-tendo-optional), which create the `tls` and `tls-ca` directories.

1. Give the proxy the certificate of your internal CA:

   ```sh
   cp tls-ca/ca.crt certs/tendo-app-ca.crt
   ```

2. With `host` and `examples` set as in step 1 of the [setup](#set-up-the-proxy), replace the configuration of your proxy with its HTTPS variant. Caddy:

   ```sh
   curl -fsSL -o Caddyfile "$examples/Caddyfile.upstream-tls" && sed -i "s/tendo\.test/$host/g" Caddyfile
   ```

   Nginx:

   ```sh
   curl -fsSL -o nginx.conf "$examples/nginx.upstream-tls.conf" && sed -i "s/tendo\.test/$host/g" nginx.conf
   ```

   Traefik; `traefik.yml` stays the same:

   ```sh
   curl -fsSL -o traefik-dynamic.yml "$examples/traefik-dynamic.upstream-tls.yml" && sed -i "s/tendo\.test/$host/g" traefik-dynamic.yml
   ```

3. Apply both changes and [check](#check-it) again:

   ```sh
   docker compose up -d --force-recreate --wait
   ```

The proxy verifies that the app's certificate is signed by your CA and issued for the name `app`. If not, it refuses the connection: Caddy and Nginx answer 502, Traefik 500, while the app itself stays healthy. Fix the certificate; do not switch verification off.

#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if docker image inspect relayhub-node:24.24.0 >/dev/null 2>&1; then exit 0; fi
mkdir -p runtime
cd runtime
fetch() {
  curl --fail --max-time 200 --retry 2 -sSL "https://registry.npmjs.org/$1/-/$1-$2.tgz" -o "$1.tgz"
  test "$(openssl dgst -sha512 -binary "$1.tgz" | openssl base64 -A)" = "$3"
}
fetch node-linux-x64 24.24.0 'xYN4A7XAcYxmqIBttSk7fqc+bJzsZoID7vOkRt0Q15P21Sjc9NdoOQWk94YYs8LQNaCUhN7P0Kz0quC7Q6+/TA=='
fetch npm 11.21.3 '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg=='
tar -xzf node-linux-x64.tgz --strip-components=2 package/bin/node
mkdir -p npm
tar -xzf npm.tgz -C npm --strip-components=1
if test -r /etc/pki/tls/certs/ca-bundle.crt; then
  cp /etc/pki/tls/certs/ca-bundle.crt ca.crt
else
  cp /etc/ssl/certs/ca-certificates.crt ca.crt
fi
cat >Dockerfile <<'END'
FROM postgres:18.4
ENTRYPOINT []
CMD ["node"]
COPY node /usr/local/bin/node
COPY npm /usr/local/lib/node_modules/npm
COPY ca.crt /etc/ssl/certs/ca-certificates.crt
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && node --version && npm --version
USER 10001:10001
WORKDIR /app
END
docker build -t relayhub-node:24.24.0 .

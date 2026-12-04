FROM node:22-alpine@sha256:16e22a550f3863206a3f701448c45f7912c6896a62de43add43bb9c86130c3e2

# CVE-2026-14456: the pinned base is Alpine 3.24.1 and still carries
# libssl3/libcrypto3 3.5.7-r0, while Alpine 3.24 ships the fixed 3.5.8-r0.
# The image vulnerability gate rejects it, which is what has been failing
# "CI - Main" on this image since 2026-08-27. Upgrading the two packages here
# rather than moving the digest pin keeps the fix independent of when the
# upstream node tag is rebuilt; ORISO-Frontend's Dockerfile.storybook does the
# same for the same CVE.
# CVE-2026-107891 (musl and musl-utils 1.2.6-r2, fixed in 1.2.6-r3) and
# CVE-2026-85091 (zlib 1.3.2-r0, fixed in 1.3.2-r1) failed the same gate on
# 2026-11-13 and kept the eviction build (16eb072) from being published.
# CVE-2026-140044 (busybox, busybox-binsh and ssl_client 1.37.0-r31, fixed in
# 1.37.0-r32) failed the v2.0.19 release scan; the minimum versions fail the
# build if the Alpine repo lacks the fix.
RUN apk upgrade --no-cache libssl3 libcrypto3 musl musl-utils zlib \
        busybox busybox-binsh ssl_client \
    && apk add --no-cache \
        'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32'

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    # npm is a build-time tool only; its bundled dependencies (tar, sigstore,
    # brace-expansion, picomatch, ...) carry fixable CVEs flagged by the image
    # vulnerability gate. The runtime is plain `node server.js`, so drop npm
    # (and corepack) from the shipped image entirely.
    && rm -rf /usr/local/lib/node_modules/npm \
              /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm \
              /usr/local/bin/npx \
              /usr/local/bin/corepack

COPY server.js lifecycle.js eviction.js rate-limiter.js ./

USER 1000:1000

EXPOSE 3010

CMD ["node", "server.js"]

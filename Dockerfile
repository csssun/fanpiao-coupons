FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-certifi python3-requests ca-certificates curl tar \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production FANPIAO_DATA=/opt/fanpiao FANPIAO_TEMP=/tmp/fanpiao-visitors
COPY package.json ./
COPY server ./server
COPY public ./public
COPY test ./test
# Pin the official component during build. Only transient per-visitor homes are writable at runtime.
RUN node --test && node server/setup.mjs && chmod -R a+rX,go-w /opt/fanpiao
USER node
EXPOSE 10000
CMD ["node", "server/render.mjs"]


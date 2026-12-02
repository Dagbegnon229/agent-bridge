# agent-bridge relay: tiny, zero-dependency mailbox server.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
# The relay only needs Node's standard library; no npm install required.
RUN mkdir -p /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8787 RELAY_DATA=/data/relay.json
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "bin/agent-bridge.js", "relay"]

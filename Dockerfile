# Kebábkův date picker: one Node process, no dependencies, data in a SQLite file on the /data volume.
FROM node:26-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public

# the app runs as the image's unprivileged "node" user and writes only to /data
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/manifest.webmanifest || exit 1

CMD ["node", "server.js"]

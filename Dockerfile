FROM node:24-alpine
RUN apk add --no-cache su-exec && mkdir -p /data
WORKDIR /app
COPY package.json dev.mjs ./
COPY dist/ dist/
COPY server/ server/
ENV PORT=4173 BETA_DATA_DIR=/data
EXPOSE 4173
# The mounted volume may be root-owned. Drop privileges before starting Node.
CMD ["sh", "-ec", "chown node:node /data && exec su-exec node:node node dev.mjs --beta"]

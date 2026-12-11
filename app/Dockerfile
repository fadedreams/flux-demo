FROM node:24-alpine
WORKDIR /app
COPY server.js .
ARG VERSION=dev
ENV APP_VERSION=$VERSION
USER node
CMD ["node", "server.js"]

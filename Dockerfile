FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ENV NODE_ENV=development
ENV HOST=0.0.0.0
ENV PORT=5173
ENV NODE_OPTIONS=--dns-result-order=ipv4first

EXPOSE 5173
VOLUME ["/app/.local"]

CMD ["npx", "vite", "--host", "0.0.0.0", "--port", "5173"]

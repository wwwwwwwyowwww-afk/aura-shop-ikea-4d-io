FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs ./
COPY public ./public
ENV PORT=4180
EXPOSE 4180
CMD ["node", "server.mjs"]

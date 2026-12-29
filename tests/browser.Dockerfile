FROM 3d-design-collaboration-agent:0.6.0 AS agent
FROM mcr.microsoft.com/playwright:v1.57.0-noble
WORKDIR /qa
RUN npm install --no-audit --no-fund --ignore-scripts playwright-core@1.57.0
COPY --from=agent /usr/local/bin/agent /usr/local/bin/agent
COPY tests/browser.mjs ./
CMD ["node", "browser.mjs"]
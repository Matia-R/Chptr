/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */
import { withPostHogConfig } from "@posthog/nextjs-config";

import "./src/env.js";

const posthogIngestHost = new URL(
  process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com",
).hostname;
const posthogAssetHost = posthogIngestHost.replace(
  ".i.posthog.com",
  "-assets.i.posthog.com",
);

/** @type {import("next").NextConfig} */
const config = {
  reactStrictMode: false,
  skipTrailingSlashRedirect: true,
  serverExternalPackages: [
    "onnxruntime-node",
    "onnxruntime-web",
    "@huggingface/transformers",
    "sharp",
  ],
  experimental: {
    turbo: {
      resolveAlias: {
        "@huggingface/transformers":
          "@huggingface/transformers/dist/transformers.web.js",
      },
    },
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.alias = {
      ...webpackConfig.resolve.alias,
      sharp$: false,
      "onnxruntime-node$": false,
    };
    return webpackConfig;
  },
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: `https://${posthogAssetHost}/static/:path*`,
      },
      {
        source: "/ingest/array/:path*",
        destination: `https://${posthogAssetHost}/array/:path*`,
      },
      {
        source: "/ingest/:path*",
        destination: `https://${posthogIngestHost}/:path*`,
      },
    ];
  },
};

const personalApiKey = process.env.POSTHOG_API_KEY?.trim();
const projectId = process.env.POSTHOG_PROJECT_ID?.trim();

export default personalApiKey && projectId
  ? withPostHogConfig(config, {
      personalApiKey,
      projectId,
      host: posthogIngestHost.includes("eu.")
        ? "https://eu.posthog.com"
        : "https://us.posthog.com",
      sourcemaps: {
        enabled: true,
        deleteAfterUpload: true,
        failOnError: false,
      },
    })
  : config;

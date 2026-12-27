/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */
import "./src/env.js";

/** @type {import("next").NextConfig} */
const config = {
  reactStrictMode: false,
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
};

export default config;

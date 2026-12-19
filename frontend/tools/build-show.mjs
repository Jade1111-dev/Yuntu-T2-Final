import { readFileSync as read, writeFileSync as write } from "node:fs";
import { build } from "esbuild";
for (const lightweight of [false, true]) {
  const bundle = await build({
    entryPoints: ["src/show/Show.tsx"],
    bundle: true,
    write: false,
    minify: true,
    format: "iife",
    outfile: "dist/show.js",
    legalComments: "inline",
    target: "es2022",
    jsx: "automatic",
    define: {
      __MAP_ONLY__: String(lightweight),
      "process.env.NODE_ENV": '"production"',
    },
  });
  const script = bundle.outputFiles
    .find((x) => x.path.endsWith(".js"))
    .text.replace(/<\/script/gi, "<\\/script");
  const css = bundle.outputFiles.find((x) => x.path.endsWith(".css")).text;
  const asset = lightweight
    ? ""
    : read("public/app/t2.glb.gz").toString("base64");
  const license = read("node_modules/three/LICENSE", "utf8");
  write(
    lightweight ? "dist/show-map.html" : "dist/show.html",
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>云途 · 白云机场 T2 换口与咖啡决策</title><style>${css}</style></head>
<body><div id="show"></div><!-- Three.js\n${license} --><script type="application/octet-stream" id="model">${asset}</script><script>${script}</script></body></html>`,
  );
}

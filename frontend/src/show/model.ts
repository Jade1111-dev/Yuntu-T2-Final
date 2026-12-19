import data from "./itinerary.json";
let model: Promise<ArrayBuffer> | undefined;
async function read() {
  const encoded = document.getElementById("model")?.textContent?.trim();
  let bytes: Uint8Array<ArrayBuffer>;
  if (encoded) {
    const raw = atob(encoded);
    bytes = new Uint8Array(raw.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
  } else {
    if (location.protocol === "file:") throw Error("缺少本地模型");
    const response = await fetch("/app/t2.glb.gz", { cache: "force-cache" });
    if (!response.ok) throw Error("无法加载航站楼模型");
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  const glb =
    bytes[0] === 31 && bytes[1] === 139
      ? await new Response(
          new Blob([bytes])
            .stream()
            .pipeThrough(new DecompressionStream("gzip")),
        ).arrayBuffer()
      : bytes.buffer;
  if (glb.byteLength !== 50579724) throw Error("模型长度不匹配");
  if (crypto.subtle) {
    const check = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", glb)),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
    if (check !== data.hash) throw Error("模型版本不匹配");
  }
  return glb;
}
export function getModel() {
  return (model ??= read().catch((e) => {
    model = undefined;
    throw e;
  }));
}

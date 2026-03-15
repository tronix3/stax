import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const repoRoot = process.cwd();
const inputSvg = path.join(repoRoot, "public", "brand", "stax-mark.svg");
const outDir = path.join(repoRoot, "public", "brand");

const sizes = [16, 32, 48, 128];

async function main() {
  const svg = await fs.readFile(inputSvg);
  await fs.mkdir(outDir, { recursive: true });

  await Promise.all(
    sizes.map(async (size) => {
      const outPath = path.join(outDir, `icon-${size}.png`);
      const png = await sharp(svg, { density: 512 })
        .resize(size, size, { fit: "cover" })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer();
      await fs.writeFile(outPath, png);
      process.stdout.write(`wrote ${path.relative(repoRoot, outPath)}\n`);
    })
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});


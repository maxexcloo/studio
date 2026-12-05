// Fails the build when the bundle uses a Mantine class that no stylesheet defines, which means a
// component is missing from `src/theme/mantine.css`.
import { readFileSync, readdirSync } from "node:fs";

const assets = new URL("../dist/assets/", import.meta.url);
const classes = (extension: string) =>
  new Set(
    readdirSync(assets)
      .filter((file) => file.endsWith(extension))
      .flatMap(
        (file) => readFileSync(new URL(file, assets), "utf8").match(/\bm_[0-9a-f]{8}\b/g) ?? [],
      ),
  );
const styled = classes(".css");
const unstyled = [...classes(".js")].filter((name) => !styled.has(name));

if (unstyled.length) {
  console.error(
    `Mantine classes without styles (add their component to src/theme/mantine.css): ${unstyled.join(", ")}`,
  );
  process.exit(1);
}

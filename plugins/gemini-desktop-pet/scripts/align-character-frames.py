"""Register the built-in sprites on the r19 lattice without resampling artwork."""

import argparse
from hashlib import sha256
from pathlib import Path

from PIL import Image


CELL = 512
COLUMNS = 4
ROWS = 3
UNCHANGED = (0,) * (COLUMNS * ROWS)
# Planted poses use the lower-body center. Dragging uses the face center so
# asymmetric feet and the authored lift retain their relative motion.
CORRECTIONS = {
    'wave': ('5f662b969dea366cd26a97338f4d2632624fd899a629625a6ab216d495ba83db',
             (-3, 2, 6, 10) * ROWS, UNCHANGED),
    'stretch': ('36d4e2daa538115e8fda0c96ee1cf0484fac4d9d5a0759c035d4beae65eebb5d',
                (-22, -2, 19, 36) * ROWS, UNCHANGED),
    'look': ('3e83d749bc324b41419f05d771a1c6ce2eea123bd6c2bafb1f3cfe51636b8cad',
             (-18, -4, 12, 23) * ROWS, UNCHANGED),
    'dragging': ('173119b5f57d576ae231f040c137bcb5be9c6f563070320fb63e86b00bff9520',
                 (-5, 10, 20, 16, -8, -4, 7, 9, -7, 0, 8, 9),
                 (-6, -1, 1, -6, 22, 23, 18, 10, 4, 4, 5, 5)),
    # Keep the jump apex and ease the larger steps before takeoff and landing.
    'celebrate': ('5f87184acf68e280a9cea3c349ef4344903c42cf5e2b9c81b8d565b0dc14560f',
                  UNCHANGED, (0, 0, -1, -4, 5, 13, -7, -4, -2, 0, 0, -1)),
}


def align_atlas(
    source: Path, expected_hash: str, horizontal: tuple[int, ...], vertical: tuple[int, ...]
) -> Image.Image:
    if sha256(source.read_bytes()).hexdigest() != expected_hash:
        raise ValueError(f'{source.name}: expected the original r19 atlas')
    with Image.open(source) as atlas:
        if atlas.mode != 'RGBA' or atlas.size != (COLUMNS * CELL, ROWS * CELL):
            raise ValueError(f'{source.name}: unexpected atlas format')
        result = Image.new('RGBA', atlas.size)
        for i, (dx, dy) in enumerate(zip(horizontal, vertical, strict=True)):
            x, y = i % COLUMNS * CELL, i // COLUMNS * CELL
            frame = atlas.crop((x, y, x + CELL, y + CELL))
            bounds = frame.getbbox()
            if bounds is None:
                raise ValueError(f'{source.name}: empty frame {i + 1}')
            left, top, right, bottom = bounds
            if not (0 < left + dx < right + dx < CELL and 0 < top + dy < bottom + dy < CELL):
                raise ValueError(f'{source.name}: translation would clip frame {i + 1}')
            # Paste without a mask, preserving the original RGBA values.
            result.paste(frame.crop(bounds), (x + left + dx, y + top + dy))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original_atlases', type=Path)
    parser.add_argument('output_directory', type=Path)
    args = parser.parse_args()
    if args.original_atlases.resolve() == args.output_directory.resolve():
        parser.error('Use a separate output directory to preserve the original atlases.')
    atlases = {}
    for action, (digest, horizontal, vertical) in CORRECTIONS.items():
        name = f'{action}-atlas.png'
        atlases[name] = align_atlas(args.original_atlases / name, digest, horizontal, vertical)
    args.output_directory.mkdir(parents=True, exist_ok=True)
    for name, atlas in atlases.items():
        atlas.save(args.output_directory / name)


if __name__ == '__main__':
    main()

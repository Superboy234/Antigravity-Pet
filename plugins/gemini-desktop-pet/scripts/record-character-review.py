"""Export a deterministic three-loop review from the packaged sprite frames."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw


BACKDROPS = ('dark', 'light', 'checker')
TILE = 192
COLORS = {'dark': '#16131e', 'light': '#f9f8fc'}


def load_frames(manifest_file):
    raw = json.loads(manifest_file.read_text(encoding='utf-8'))
    atlases = []
    for atlas in raw['atlases']:
        with Image.open(manifest_file.parent / atlas['image']) as image:
            atlases.append(image.convert('RGBA'))
    frames, durations = {}, {}
    for name, action in raw['actions'].items():
        frames[name] = []
        durations[name] = action['frameDurationsMs']
        for frame in action['frames']:
            cell = raw['frameSources'][frame]
            x, y, w, h = cell['rect']
            frames[name].append(atlases[cell['atlas']].crop((x, y, x + w, y + h)))
    first = next(iter(durations.values()))
    if any(value != first or len(frames[name]) != len(first) for name, value in durations.items()):
        raise ValueError('This synchronized review requires matching frame timing across actions.')
    return frames, first


def composite(frame, background):
    canvas = Image.new('RGBA', (TILE, TILE), COLORS.get(background, '#8b8997'))
    if background == 'checker':
        draw = ImageDraw.Draw(canvas)
        for y in range(0, TILE, 16):
            for x in range(0, TILE, 16):
                if (x // 16 + y // 16) % 2:
                    draw.rectangle((x, y, x + 15, y + 15), fill='#b5b4bf')
    canvas.alpha_composite(frame.resize((TILE, TILE), Image.Resampling.LANCZOS))
    return canvas.convert('RGB')


def grid(frames, index, background, title):
    columns, gutter, label_height = 4, 9, 19
    rows = (len(frames) + columns - 1) // columns
    width = columns * (TILE + gutter) + gutter
    height = rows * (TILE + label_height + gutter) + 43
    canvas = Image.new('RGB', (width + width % 2, height + height % 2), '#272434')
    draw = ImageDraw.Draw(canvas)
    draw.text((gutter, 8), title, fill='white')
    for offset, (name, images) in enumerate(frames.items()):
        x = gutter + offset % columns * (TILE + gutter)
        y = 30 + offset // columns * (TILE + label_height + gutter)
        draw.text((x, y), name, fill='#e8dcfa')
        canvas.paste(composite(images[index], background), (x, y + label_height))
    return canvas


def seams(frames):
    width = 6 * (TILE + 6) + 6
    height = ((len(frames) + 2) // 3) * (TILE + 25) + 26
    canvas = Image.new('RGB', (width, height), '#272434')
    draw = ImageDraw.Draw(canvas)
    draw.text((6, 5), 'LOOP SEAMS | Last frame -> first frame on the same canvas', fill='white')
    for index, (name, images) in enumerate(frames.items()):
        x, y = 6 + index % 3 * (TILE + 6) * 2, 25 + index // 3 * (TILE + 25)
        draw.text((x, y), f'{name}  last / first', fill='#e8dcfa')
        for i, frame in enumerate((images[-1], images[0])):
            canvas.paste(composite(frame, 'dark'), (x + i * (TILE + 6), y + 17))
    return canvas


def record(frames, durations, target, factor):
    # All durations are multiples of 20 ms. Preserve each frame's hold at 50 fps.
    fps = 50
    ticks = [ms * factor * fps // 1000 for ms in durations]
    if any(tick * 1000 != ms * factor * fps for tick, ms in zip(ticks, durations)):
        raise ValueError('Frame durations cannot be represented exactly at the review rate.')
    size = grid(frames, 0, 'dark', '').size
    command = ['ffmpeg', '-nostdin', '-loglevel', 'error', '-n', '-f', 'rawvideo', '-pixel_format', 'rgb24',
               '-video_size', f'{size[0]}x{size[1]}', '-framerate', str(fps), '-i', 'pipe:0', '-c:v', 'libx264',
               '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(target)]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
        for loop, background in enumerate(BACKDROPS, start=1):
            for index, tick in enumerate(ticks):
                title = f'{1 / factor:g}x | LOOP {loop}/3 | {background.upper()} | FRAME {index + 1:02}/{len(ticks)}'
                frame = grid(frames, index, background, title).tobytes()
                for _ in range(tick):
                    encoder.stdin.write(frame)
        encoder.stdin.close()
        if encoder.wait():
            raise RuntimeError('ffmpeg failed')
    return {'file': target.name, 'fps': fps, 'frames': sum(ticks) * len(BACKDROPS),
            'durationMs': sum(durations) * factor * len(BACKDROPS)}


def metrics(images):
    boxes = [image.getchannel('A').point(lambda value: 255 if value >= 16 else 0).getbbox() for image in images]
    if any(box is None for box in boxes):
        raise ValueError('Missing visible frame.')
    first, last = (np.asarray(composite(image, 'dark'), dtype=np.int16) for image in (images[0], images[-1]))
    diff = np.abs(first - last)
    return {'alpha16Bboxes': boxes, 'bottomRangePx': [min(box[3] for box in boxes), max(box[3] for box in boxes)],
            'firstToLastRgbMeanDelta': round(float(np.mean(diff)), 3),
            'firstToLastChangedPercent': round(float(np.any(diff > 12, axis=2).mean() * 100), 3)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('manifest', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    frames, durations = load_frames(args.manifest)
    seams(frames).save(args.output / 'loop-seams.png')
    for index in (0, 4, 7):
        grid(frames, index, 'light', f'CHARACTER COMPARISON | FRAME {index + 1}').save(args.output / f'pose-{index + 1:02}.png')
    clips = [record(frames, durations, args.output / name, factor)
             for name, factor in (('three-loops-1x.mp4', 1), ('three-loops-quarter.mp4', 4))]
    report = {'sourceManifestSha256': hashlib.sha256(args.manifest.read_bytes()).hexdigest(),
              'scope': 'Atlas playback and visual review, independent of Windows window capture',
              'backgroundPerLoop': BACKDROPS, 'clips': clips,
              'actions': {name: metrics(images) for name, images in frames.items()}}
    (args.output / 'recording.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'actions': len(frames), 'clips': clips}))


if __name__ == '__main__':
    main()

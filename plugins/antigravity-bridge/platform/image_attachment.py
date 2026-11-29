"""Normalize a selected local raster image for Antigravity's Media payload."""

import base64
import json
import os
import stat
import sys

from PySide6.QtCore import QBuffer, QIODevice, QSize, Qt
from PySide6.QtGui import QColorSpace, QImage, QImageReader, QImageWriter, QPainter

SOURCE_LIMIT = 20 * 1024 * 1024
FORMATS = {'png': b'png', 'jpg': b'jpeg', 'jpeg': b'jpeg', 'webp': b'webp'}


def bounded_size(size, edge):
    longest = max(size.width(), size.height())
    if longest <= edge:
        return size
    return QSize(max(1, size.width() * edge // longest), max(1, size.height() * edge // longest))


def fit(image, edge):
    size = bounded_size(image.size(), edge)
    if size == image.size():
        return image
    return image.scaled(size, Qt.AspectRatioMode.IgnoreAspectRatio,
                        Qt.TransformationMode.SmoothTransformation)


def decode(file, fmt):
    with open(file, 'rb') as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > SOURCE_LIMIT:
            raise ValueError('invalid-source')
        data = source.read(SOURCE_LIMIT + 1)
    if not data or len(data) > SOURCE_LIMIT:
        raise ValueError('invalid-source')

    buffer = QBuffer()
    buffer.setData(data)
    buffer.open(QIODevice.OpenModeFlag.ReadOnly)
    reader = QImageReader(buffer)
    reader.setDecideFormatFromContent(True)
    reader.setAutoTransform(True)
    QImageReader.setAllocationLimit(128)
    size = reader.size()
    if (bytes(reader.format()) != fmt or not size.isValid() or size.isEmpty()
            or size.width() * size.height() > 32_000_000):
        raise ValueError('invalid-image')
    if max(size.width(), size.height()) > 1024:
        reader.setScaledSize(bounded_size(size, 1024))
    image = fit(reader.read(), 1024)
    if image.isNull():
        raise ValueError('invalid-image')

    # Paint onto a fresh image so EXIF and arbitrary text chunks are discarded.
    srgb = QColorSpace(QColorSpace.NamedColorSpace.SRgb)
    if image.colorSpace().isValid():
        image.convertToColorSpace(srgb)
    clean = QImage(image.size(), QImage.Format.Format_ARGB32)
    clean.setColorSpace(srgb)
    clean.fill(Qt.GlobalColor.transparent)
    painter = QPainter(clean)
    painter.drawImage(0, 0, image)
    painter.end()
    return clean


def encode(image, fmt, edge, limit):
    qualities = (-1,) if fmt == b'png' else (88, 72, 56, 40)
    while edge >= 32:
        scaled = fit(image, edge)
        for quality in qualities:
            buffer = QBuffer()
            buffer.open(QIODevice.OpenModeFlag.WriteOnly)
            writer = QImageWriter(buffer, fmt)
            writer.setQuality(quality)
            if not writer.write(scaled):
                raise ValueError('encode-failed')
            data = buffer.data()
            if data.size() <= limit:
                return base64.b64encode(bytes(data)).decode('ascii')
        edge = edge * 3 // 4
    raise ValueError('encoded-image-too-large')


def main():
    file, extension = sys.argv[1:]
    fmt = FORMATS[extension]
    image = decode(file, fmt)
    print(json.dumps({
        'ok': True,
        'inlineData': encode(image, fmt, 1024, 1024 * 1024),
        'thumbnail': encode(image, b'png', 320, 10 * 1024),
    }))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError):
        print(json.dumps({'ok': False}))
        sys.exit(1)

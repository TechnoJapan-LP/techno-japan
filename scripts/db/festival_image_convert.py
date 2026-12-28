"""標準入力の画像を 480×252 WebP に変換する。"""
import io
import sys
import warnings

from PIL import Image, ImageCms, ImageOps

SIZE = (480, 252)
BACKGROUND = "#141414"


def convert(data):
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as source:
        if (source.width * source.height > 40_000_000
                or getattr(source, "is_animated", False)
                or source.get_format_mimetype() == "image/apng"):
            raise ValueError
        image = ImageOps.exif_transpose(source)
        alpha = image.convert("RGBA").getchannel("A")
        profile = image.info.get("icc_profile")
        if profile:
            color = image if image.mode in ("CMYK", "L", "RGB") else image.convert("RGB")
            try:
                image = ImageCms.profileToProfile(
                    color, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                    ImageCms.createProfile("sRGB"), outputMode="RGB",
                )
            except (ImageCms.PyCMSError, OSError):
                image = image.convert("RGB")
        else:
            image = image.convert("RGB")
        flat = Image.new("RGB", image.size, BACKGROUND)
        flat.paste(image, mask=alpha)
        if 1.5 <= flat.width / flat.height <= 2.4:
            result = ImageOps.fit(flat, SIZE, method=Image.Resampling.LANCZOS)
        else:
            fitted = ImageOps.contain(flat, SIZE, method=Image.Resampling.LANCZOS)
            result = Image.new("RGB", SIZE, BACKGROUND)
            result.paste(fitted, ((SIZE[0] - fitted.width) // 2, (SIZE[1] - fitted.height) // 2))
        for quality in (85, 75, 65, 55, 45, 35):
            output = io.BytesIO()
            result.save(output, "WEBP", quality=quality)
            if output.tell() <= 30_000:
                return output.getvalue()
        raise ValueError


if __name__ == "__main__":
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            sys.stdout.buffer.write(convert(sys.stdin.buffer.read()))
    except Exception:
        sys.exit(1)

#!/usr/bin/env bash
# Turns full-size app pictures into the sizes the home page uses. Needs cwebp (brew install webp).
#
#   scripts/app-pictures.sh <folder>
#
# <folder> holds plan-light.png, plan-dark.png and so on, one light and one dark for each of:
# recipe, library, save, plan, review, cook, redrice. All must have the same shape (804x1748 today).
set -euo pipefail

from="${1:?Give the folder that holds the PNG app pictures}"
to="$(cd "$(dirname "$0")/.." && pwd)/public/images/app"
mkdir -p "$to"

for screen in recipe library save plan review cook redrice; do
  for theme in light dark; do
    for width in 480 640 804; do
      cwebp -quiet -q 80 -m 6 -sharp_yuv -resize "$width" 0 "$from/$screen-$theme.png" -o "$to/$screen-$theme-$width.webp"
    done
  done
done
echo "Wrote 42 pictures to $to"

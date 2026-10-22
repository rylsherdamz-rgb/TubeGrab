# Draws the TubeGrab icon (red rounded square, white play triangle over a download tray) at any size.
import sys, os
from PIL import Image, ImageDraw

def draw(size):
    S = 1024
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=(255, 59, 59, 255))
    w = (255, 255, 255, 255)
    # play triangle pointing down = "download"
    d.polygon([(312, 250), (712, 250), (512, 600)], fill=w)
    d.rectangle([452, 170, 572, 300], fill=w)
    # tray
    d.rounded_rectangle([250, 680, 774, 760], radius=40, fill=w)
    return im.resize((size, size), Image.LANCZOS)

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
big = draw(1024)
big.resize((512, 512), Image.LANCZOS).save(f'{out}/icon.png')
big.save(f'{out}/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
appx = f'{out}/appx'
os.makedirs(appx, exist_ok=True)
for name, (w, h) in {'StoreLogo': (50, 50), 'Square44x44Logo': (44, 44), 'Square150x150Logo': (150, 150), 'LargeTile': (310, 310), 'SmallTile': (71, 71)}.items():
    draw(w).save(f'{appx}/{name}.png')
# wide tile: icon centered on the app background
wide = Image.new('RGBA', (310, 150), (15, 17, 21, 255))
wide.alpha_composite(draw(110), (100, 20))
wide.save(f'{appx}/Wide310x150Logo.png')

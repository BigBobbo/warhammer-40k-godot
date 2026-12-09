import cv2, numpy as np
def fg_mask(im):
    r, g, b = im[:,:,0], im[:,:,1], im[:,:,2]
    mean = im.mean(2); sat = im.max(2) - im.min(2)
    beige = (b - r <= -5) & (sat < 24) & (mean > 140) & (r >= g - 2)
    red = (r - g > 60) & (r - b > 50)
    blue = (b - r > 45) & (b > g)
    white = (mean > 235)
    return ~(beige | red | blue | white)

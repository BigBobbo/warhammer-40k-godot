"""Joins movement models that were trained apart (training/movement.py) into one weights file: the model's answer is the average of its nets.

  python training/join.py <out.json> <weights.json ...>

They must have been trained on the same cards, scaled the same way, and all with or all without the judge's estimate.
"""
import json, sys

out, files = sys.argv[1], sys.argv[2:]
parts = [json.load(open(f)) for f in files]
first = parts[0]
for f, p in zip(files, parts):
    for k in first.keys() | p.keys():
        assert k in ('members', 'decisions') or first.get(k) == p.get(k), f'{f}: {k} is not the same as in {files[0]}'
json.dump({**first, 'decisions': max(p['decisions'] for p in parts), 'members': [m for p in parts for m in p['members']]}, open(out, 'w'))
print(out, sum(len(p['members']) for p in parts), 'nets')

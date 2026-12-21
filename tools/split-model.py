"""Splits the Sketchfab "Playstation 5 Dualsense" glTF (AHarmlessPotato, CC BY 4.0) into separately moving parts.

Usage: py -3 tools/split-model.py  (expects the unzipped download in D below; writes public/models/dualsense.glb)
"""
import json, struct, io, numpy as np
from PIL import Image
D = r'C:\Users\jhonr\jobsweep\run57\models\potato'
OUT = r'C:\Users\jhonr\dualsense-testbench\public\models\dualsense.glb'
g = json.load(open(D + r'\scene.gltf')); buf = open(D + r'\scene.bin', 'rb').read()
CT = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}; NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
def acc(i):
    a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; n = NC[a['type']]; dt = np.dtype(CT[a['componentType']])
    off = v.get('byteOffset', 0) + a.get('byteOffset', 0); stride = v.get('byteStride', 0) or n * dt.itemsize
    raw = np.frombuffer(buf, np.uint8, count=stride * (a['count'] - 1) + n * dt.itemsize, offset=off)
    out = np.lib.stride_tricks.as_strided(raw, (a['count'], n * dt.itemsize), (stride, 1)).copy().view(dt)
    return out.reshape(a['count'], n) if n > 1 else out.ravel()

def components(pos, tri):
    _, inv = np.unique(np.round(pos, 5), axis=0, return_inverse=True); inv = inv.ravel()
    parent = list(range(inv.max() + 1))
    def find(x):
        while parent[x] != x: parent[x] = parent[parent[x]]; x = parent[x]
        return x
    for a, b, c in inv[tri]:
        ra, rb, rc = find(a), find(b), find(c); parent[rb] = ra; parent[rc] = ra
    roots = np.array([find(x) for x in range(len(parent))])
    vcomp = roots[inv]
    return vcomp[tri[:, 0]], vcomp

def classify(mesh, c):
    x, y, z = c
    if mesh == 0:
        if abs(x) < 0.05 and 0.38 < y < 0.55 and z > 0.2: return 'touchpad'
        return None
    if mesh != 1: return None
    if abs(x + 0.623) < 0.16 and 0.12 < y < 0.43 and z > 0.25:
        dx, dy = x + 0.623, y - 0.276
        return ('right' if dx > 0 else 'left') if abs(dx) > abs(dy) else ('up' if dy > 0 else 'down')
    if abs(x - 0.623) < 0.2 and 0.08 < y < 0.47 and z > 0.25:
        dx, dy = x - 0.623, y - 0.276
        return ('circle' if dx > 0 else 'square') if abs(dx) > abs(dy) else ('triangle' if dy > 0 else 'cross')
    # Only the cap (it rises above z 0.33) tilts; the collar it sits in stays with the body.
    if abs(abs(x) - 0.317) < 0.03 and abs(y) < 0.03 and z > 0.33: return 'l3' if x < 0 else 'r3'
    if abs(abs(x) - 0.605) < 0.05 and abs(y - 0.572) < 0.05 and z < -0.05: return 'l2' if x < 0 else 'r2'
    if abs(abs(x) - 0.623) < 0.05 and abs(y - 0.59) < 0.05 and abs(z - 0.076) < 0.05: return 'l1' if x < 0 else 'r1'
    if abs(abs(x) - 0.467) < 0.03 and abs(y - 0.496) < 0.03: return 'create' if x < 0 else 'options'
    if abs(x) < 0.05 and abs(y) < 0.05 and 0.24 < z < 0.28: return 'ps'
    if abs(x) < 0.02 and abs(y + 0.107) < 0.02 and abs(z - 0.223) < 0.01: return 'mute'
    return None

CAP_MATERIAL = len(g['materials'])  # appended below
CAPPED = {'up', 'down', 'left', 'right', 'triangle', 'circle', 'cross', 'square'}
cap_alpha = np.array(Image.open(D + r'\textures\1001_baseColor.png').getchannel('A'))

def is_cap(uv):
    """Face buttons and d-pad arrows are an opaque inner piece carrying the painted symbol under a clear cap.
    The cap's texels have alpha about 51; it must stay see-through or it hides the symbol."""
    h, w = cap_alpha.shape
    px = np.clip((uv[:, 0] * w).astype(int), 0, w - 1); py = np.clip((uv[:, 1] * h).astype(int), 0, h - 1)
    return np.median(cap_alpha[py, px]) < 128

parts = {}  # name -> list of (material, positions, normals, tangents, uvs, indices)
for mi, m in enumerate(g['meshes']):
    p = m['primitives'][0]; A = p['attributes']
    pos, nor, tan, uv = acc(A['POSITION']), acc(A['NORMAL']), acc(A['TANGENT']), acc(A['TEXCOORD_0'])
    tri = acc(p['indices']).reshape(-1, 3).astype(np.int64)
    tcomp, vcomp = components(pos, tri)
    names = {}
    for label in np.unique(tcomp):
        sel = pos[vcomp == label]
        names[label] = classify(mi, (sel.min(0) + sel.max(0)) / 2) or 'body'
    caps = {label for label, name in names.items() if mi == 1 and name in CAPPED and is_cap(uv[vcomp == label])}
    tname = np.array([names[l] for l in tcomp])
    tcap = np.array([l in caps for l in tcomp])
    for name in np.unique(tname):
        for cap in (False, True):
            keep = (tname == name) & (tcap == cap)
            if not keep.any(): continue
            t = tri[keep]; used, rem = np.unique(t, return_inverse=True)
            parts.setdefault(name, []).append((CAP_MATERIAL if cap else p['material'], pos[used], nor[used], tan[used], uv[used], rem.reshape(-1, 3).astype(np.uint32)))
print('clear caps', sum(1 for k in CAPPED for q in parts.get(k, []) if q[0] == CAP_MATERIAL))

def bbox(name):
    allp = np.concatenate([q[1] for q in parts[name]]); return allp.min(0), allp.max(0)

def pivot(name):
    lo, hi = bbox(name); c = (lo + hi) / 2
    if name in ('l3', 'r3'): return np.array([c[0], c[1], 0.16], np.float32)
    if name in ('l2', 'r2'): return np.array([c[0], hi[1], hi[2]], np.float32)
    return c.astype(np.float32)

for k in sorted(parts): print(k, len(parts[k]), 'prims', 'bbox', *[v.round(3) for v in bbox(k)])
expected = {'up','down','left','right','triangle','circle','cross','square','l1','r1','l2','r2','l3','r3','create','options','ps','mute','touchpad','body'}
assert set(parts) == expected, set(parts) ^ expected

# --- textures: 2048px, JPEG unless alpha is actually used ---
images, bufviews, accessors, blob = [], [], [], bytearray()
def add_view(data, target=None):
    while len(blob) % 4: blob.append(0)
    bufviews.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(data), **({'target': target} if target else {})}); blob.extend(data); return len(bufviews) - 1
def darken_symbols(img):
    """The face-button symbols and d-pad arrows are painted mid-gray (about 152-167) on near-white plastic, which the
    scene lighting washes out. Darken only that gray where it touches the white button surface; the texture's other
    gray areas are 184 and stay as they are."""
    rgb = np.array(img.convert('RGB')).astype(np.int16)
    lum = rgb.mean(axis=2); sat = rgb.max(axis=2) - rgb.min(axis=2)
    stroke = (lum > 140) & (lum < 176) & (sat < 16)
    white = (lum > 212) & (sat < 20)
    near = np.zeros_like(white)
    for dy in range(-12, 13, 3):
        for dx in range(-12, 13, 3): near |= np.roll(np.roll(white, dy, 0), dx, 1)
    mask = stroke & near
    rgb[mask] = 72
    print('darkened symbol pixels', int(mask.sum()))
    out = Image.fromarray(rgb.astype(np.uint8), 'RGB')
    if img.mode == 'RGBA': out.putalpha(img.getchannel('A'))
    return out

opaque = set()
for i, im in enumerate(g['images']):
    img = Image.open(D + '\\' + im['uri'].replace('/', '\\'))
    if im['uri'].endswith('1001_baseColor.png'): img = darken_symbols(img)
    img.thumbnail((2048, 2048), Image.LANCZOS)
    if 'emissive' in im['uri']:
        # A white mask, so the page can tint the light bar to any color through the material's emissive color.
        img = img.convert('L').point(lambda v: 255 if v > 24 else 0)
    # Sketchfab shows this model opaque; its baseColor alpha is painting residue, and BLEND made the shell see-through.
    has_alpha = False
    out = io.BytesIO()
    if has_alpha: img.save(out, 'PNG', optimize=True); mime = 'image/png'
    else: img.convert('RGB').save(out, 'JPEG', quality=88, optimize=True); mime = 'image/jpeg'
    images.append({'bufferView': add_view(out.getvalue()), 'mimeType': mime, 'name': im['uri'].split('/')[-1].split('.')[0]})
    print('image', im['uri'], img.size, mime, len(out.getvalue()) // 1024, 'KB', 'alpha' if has_alpha else '')
alpha_images = {i for i, im in enumerate(images) if im['mimeType'] == 'image/png'}
materials = json.loads(json.dumps(g['materials']))
for m in materials:
    m.pop('alphaMode', None)
    if 'emissiveTexture' in m: m['emissiveFactor'] = [0.16, 0.5, 1.0]
materials.append({'name': 'button-cap', 'alphaMode': 'BLEND', 'doubleSided': False,
                  'pbrMetallicRoughness': {'baseColorFactor': [0.92, 0.92, 0.95, 0.22], 'metallicFactor': 0.0, 'roughnessFactor': 0.25}})

def add_acc(arr, ctype, typ, target, minmax=False):
    v = add_view(arr.tobytes(), target)
    a = {'bufferView': v, 'componentType': ctype, 'count': len(arr), 'type': typ}
    if minmax: a['min'] = arr.min(0).tolist(); a['max'] = arr.max(0).tolist()
    accessors.append(a); return len(accessors) - 1

meshes, nodes = [], []
for name in sorted(parts):
    pv = pivot(name) if name != 'body' else np.zeros(3, np.float32)
    prims = []
    for mat, pos, nor, tan, uv, idx in parts[name]:
        prims.append({'material': mat, 'indices': add_acc(idx.ravel(), 5125, 'SCALAR', 34963), 'attributes': {
            'POSITION': add_acc((pos - pv).astype(np.float32), 5126, 'VEC3', 34962, True), 'NORMAL': add_acc(nor.astype(np.float32), 5126, 'VEC3', 34962),
            'TANGENT': add_acc(tan.astype(np.float32), 5126, 'VEC4', 34962), 'TEXCOORD_0': add_acc(uv.astype(np.float32), 5126, 'VEC2', 34962)}})
    meshes.append({'name': name, 'primitives': prims})
    nodes.append({'name': name, 'mesh': len(meshes) - 1, 'translation': pv.tolist()})
nodes.append({'name': 'DualSense', 'children': list(range(len(nodes)))})
gl = {'asset': {'version': '2.0', 'generator': 'dualsense-testbench split-model.py', 'copyright': 'Based on "Playstation 5 Dualsense" by AHarmlessPotato, CC-BY-4.0'},
      'scene': 0, 'scenes': [{'nodes': [len(nodes) - 1]}], 'nodes': nodes, 'meshes': meshes, 'materials': materials,
      'textures': g['textures'], 'samplers': g['samplers'], 'images': images, 'accessors': accessors, 'bufferViews': bufviews, 'buffers': [{'byteLength': len(blob)}]}
while len(blob) % 4: blob.append(0)
gl['buffers'][0]['byteLength'] = len(blob)
js = json.dumps(gl, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
import os; os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
    f.write(struct.pack('<II', len(js), 0x4E4F534A)); f.write(js)
    f.write(struct.pack('<II', len(blob), 0x004E4942)); f.write(blob)
print('wrote', OUT, os.path.getsize(OUT) // 1024, 'KB')

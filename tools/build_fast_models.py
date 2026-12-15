"""Builds public/models/fast-*.onnx, the light graphs Fast Mode uses, from RF-DETR-Seg Small (Apache-2.0).

    pip install torch transformers onnx onnxslim onnxconverter-common onnxruntime sympy
    Download config.json and model.safetensors from https://huggingface.co/Roboflow/rf-detr-seg-small into one folder, then
    python tools/build_fast_models.py that-folder public/models

Nothing is retrained. Compared with person-*.onnx:
  * The picture goes in smaller: 240 or 192 pixels instead of 384.
  * Every step runs on the GPU. Sorting is not possible there, and each visit to the processor stalled the GPU,
    so picking the best people is done with comparisons and a matrix product instead.
  * fast-*-f16 and -f32 hold only what is new. The weights are read out of person-f16.onnx and person-f32.onnx.
  * fast-240-q8 has 8-bit weights, for the processor. fast-192-q8 reads its weights out of that file.
Run build_models.py first: the graphs point at exact positions inside its output, so rebuild both together.
"""
import hashlib
import os
import sys
import tempfile

import numpy as np
import onnx
import onnxslim
from onnx import TensorProto as T, helper as h, numpy_helper as nh
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.transformers import optimizer
from onnxruntime.transformers.fusion_options import FusionOptions

from build_models import PEOPLE, fuse

QUERIES, PATCH = 100, 12


def export(folder, sizes, tmp):
    import torch
    from transformers import RfDetrForInstanceSegmentation
    model = RfDetrForInstanceSegmentation.from_pretrained(folder, attn_implementation='eager').eval()
    place = next(m for m in model.modules() if hasattr(m, 'interpolate_pos_encoding'))
    resize = type(place).interpolate_pos_encoding

    class Plain(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.model = model

        def forward(self, x):
            o = self.model(pixel_values=x)
            return o.logits, o.pred_boxes, o.pred_masks

    for n in sizes:
        with torch.no_grad():
            blank = torch.zeros(1, (n // PATCH) ** 2 + 1, place.cls_token.shape[-1])
            fixed = resize(place, blank, n, n).clone()
            place.interpolate_pos_encoding = lambda *a, fixed=fixed, **k: fixed
            torch.onnx.export(Plain(), (torch.randn(1, 3, n, n),), os.path.join(tmp, f'raw-{n}.onnx'), opset_version=17, dynamo=False,
                              input_names=['pixel_values'], output_names=['logits', 'pred_boxes', 'pred_masks'])


def lighten(m, size):
    """Wrap the network so RGBA pixels go in and the best people come out, without leaving the GPU."""
    g, made, nodes = m.graph, set(), []
    steps = list(g.node)

    def const(name, value, dtype):
        if name not in made:
            made.add(name)
            g.initializer.append(nh.from_array(np.array(value, dtype), name))
        return name

    def add(op, inputs, output, **attrs):
        nodes.append(h.make_node(op, inputs, [output], **attrs))
        return output

    def take():
        out = list(nodes)
        nodes.clear()
        return out

    ints = np.int64

    def pick(score, count, best, p):
        """A best x count matrix with a 1 in row r where the r-th highest score is. Multiplying by it gathers those rows."""
        row = add('Reshape', [score, const(p + 'rs', [1, count], ints)], p + 'row')
        col = add('Reshape', [score, const(p + 'cs', [count, 1], ints)], p + 'col')
        earlier = const(p + 'earlier', np.tril(np.ones((count, count)), -1), np.float32)
        more = add('Cast', [add('Greater', [row, col], p + 'gt')], p + 'more', to=T.FLOAT)
        tied = add('Mul', [add('Cast', [add('Equal', [row, col], p + 'eq')], p + 'same', to=T.FLOAT), earlier], p + 'tied')
        rank = add('ReduceSum', [add('Add', [more, tied], p + 'ahead'), const('axis1', [1], ints)], p + 'rank', keepdims=0)
        off = add('Abs', [add('Sub', [rank, const(p + 'want', np.arange(best).reshape(best, 1), np.float32)], p + 'diff')], p + 'off')
        return add('Cast', [add('Less', [off, const('half', 0.5, np.float32)], p + 'hit')], p + 'pick', to=T.FLOAT)

    # Inside the network, one TopK chooses which places in the picture deserve a query.
    places = (size // PATCH) ** 2
    top = next(k for k in steps if k.op_type == 'TopK')
    dropped, names = [top], [top.output[1]]
    while names:
        name = names.pop()
        for k in steps:
            if name in k.input and k.op_type in ('Unsqueeze', 'Expand'):
                dropped.append(k)
                names += k.output
    index = {o for k in dropped for o in k.output}
    pick(top.input[0], places, QUERIES, 'q_')
    swap = {id(top): take()}
    for k in steps:
        if k.op_type == 'GatherElements' and k.input[1] in index:
            out = k.output[0]
            add('MatMul', ['q_pick', add('Reshape', [k.input[0], const('places4', [places, 4], ints)], out + '_2d')], out + '_best')
            add('Unsqueeze', [out + '_best', const('axis0', [0], ints)], out)
            swap[id(k)] = take()

    mean = (np.array([.485, .456, .406], np.float32) * 255).reshape(1, 1, 1, 3)
    std = (np.array([.229, .224, .225], np.float32) * 255).reshape(1, 1, 1, 3)
    add('Slice', ['rgba', const('s0', [0], ints), const('s3', [3], ints), const('a3', [3], ints)], 'rgb')
    add('Mul', [add('Sub', ['rgb', const('mean', mean, np.float32)], 'centred'), const('scale', 1 / std, np.float32)], 'scaled')
    add('Transpose', ['scaled'], g.input[0].name, perm=[0, 3, 1, 2])
    head = take()

    side = size // 4
    add('Slice', ['logits', const('s1', [1], ints), const('s2', [2], ints), const('a2', [2], ints)], 'person')
    add('Reshape', ['person', const('col100', [QUERIES, 1], ints)], 'person1')
    pick('person1', QUERIES, PEOPLE, 'p_')
    add('Transpose', [add('MatMul', ['p_pick', 'person1'], 'best_score')], 'score', perm=[1, 0])
    add('MatMul', ['p_pick', add('Reshape', ['pred_boxes', const('box2d', [QUERIES, 4], ints)], 'boxes2d')], 'best_boxes')
    add('Unsqueeze', ['best_boxes', const('axis0', [0], ints)], 'boxes')
    add('MatMul', ['p_pick', add('Reshape', ['pred_masks', const('mask2d', [QUERIES, side * side], ints)], 'masks2d')], 'best_masks')
    add('Reshape', ['best_masks', const('mask4d', [1, PEOPLE, side, side], ints)], 'masks')
    tail = take()

    body = []
    for k in steps:
        if id(k) in swap:
            body += swap[id(k)]
        elif not any(k is d for d in dropped):
            body.append(k)
    del g.input[:], g.output[:]
    whole = head + body + tail
    del g.node[:]
    g.node.extend(whole)
    g.input.append(h.make_tensor_value_info('rgba', T.FLOAT, [1, size, size, 4]))
    g.output.extend([
        h.make_tensor_value_info('score', T.FLOAT, [1, PEOPLE]),
        h.make_tensor_value_info('boxes', T.FLOAT, [1, PEOPLE, 4]),
        h.make_tensor_value_info('masks', T.FLOAT, [1, PEOPLE, side, side]),
    ])
    return m


def open_norms(m):
    """Spell out layer normalisation. The processor has no fast version of it, but has one for each of its parts."""
    g, out, made = m.graph, [], set()

    def const(name, value, dtype):
        if name not in made:
            made.add(name)
            g.initializer.append(nh.from_array(np.array(value, dtype), name))
        return name

    width = {t.name: int(np.prod(t.dims)) for t in g.initializer}
    for i, k in enumerate(list(g.node)):
        attrs = {a.name: h.get_attribute_value(a) for a in k.attribute}
        if k.op_type == 'SkipLayerNormalization':
            # A fifth input is added too, and the fourth output, when used, is the sum before normalising.
            x = k.output[3] if len(k.output) > 3 and k.output[3] else f'ln{i}_x'
            extra = list(k.input[4:5])
            out.append(h.make_node('Add', k.input[:2], [f'ln{i}_y' if extra else x]))
            if extra:
                out.append(h.make_node('Add', [f'ln{i}_y', extra[0]], [x]))
            scale, bias = k.input[2], k.input[3]
        elif k.op_type == 'LayerNormalization' and attrs.get('axis', -1) == -1 and len(k.input) > 2:
            x, scale, bias = k.input[:3]
        else:
            out.append(k)
            continue
        p, eps = f'ln{i}_', attrs.get('epsilon', 1e-5)
        out += [
            h.make_node('ReduceMean', [x], [p + 'mean'], axes=[-1], keepdims=1),
            h.make_node('Sub', [x, p + 'mean'], [p + 'c']),
            h.make_node('ReduceSumSquare', [p + 'c'], [p + 'sum'], axes=[-1], keepdims=1),
            h.make_node('Div', [p + 'sum', const(f'ln_w{width[scale]}', width[scale], np.float32)], [p + 'var']),
            h.make_node('Add', [p + 'var', const(f'ln_e{eps:.0e}', eps, np.float32)], [p + 'var_e']),
            h.make_node('Sqrt', [p + 'var_e'], [p + 'std']),
            h.make_node('Div', [p + 'c', p + 'std'], [p + 'n']),
            h.make_node('Mul', [p + 'n', scale], [p + 's']),
            h.make_node('Add', [p + 's', bias], [k.output[0]]),
        ]
    del g.node[:]
    g.node.extend(out)
    return m


def squeeze(base, tmp):
    """8-bit weights, for the processor."""
    m = optimizer.optimize_model(base, model_type='vit', num_heads=6, hidden_size=384, optimization_options=FusionOptions('vit'), opt_level=0).model
    m = onnxslim.slim(m, skip_fusion_patterns=['FusionGemm'])
    deep = {t.name for t in m.graph.initializer if len(t.dims) > 2}
    a, b = os.path.join(tmp, 'a.onnx'), os.path.join(tmp, 'b.onnx')
    onnx.save(m, a)
    quantize_dynamic(a, b, weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=['MatMul'],
                     nodes_to_exclude=[k.name for k in m.graph.node if k.op_type == 'MatMul' and deep & set(k.input)],
                     extra_options={'DefaultTensorType': T.FLOAT, 'MatMulConstBOnly': True})
    return open_norms(onnx.load(b))


def borrow(m, lender, out, halve=False):
    """Save m, leaving out every weight that already sits inside the lender's file. `halve` stores the rest in half precision."""
    raw = open(lender, 'rb').read()
    known = onnx.ModelProto()
    known.ParseFromString(raw)
    at = {}
    for t in known.graph.initializer:
        if len(t.raw_data) >= 1024:
            at[hashlib.sha1(t.raw_data).digest()] = raw.find(t.raw_data)
    g, first = m.graph, []
    for t in g.initializer:
        a, name = nh.to_array(t), t.name
        if a.nbytes < 1024:
            continue
        wide = halve and a.dtype == np.float32
        if wide:
            a = a.astype(np.float16)
        place = at.get(hashlib.sha1(a.tobytes()).digest())
        turned = place is None and a.ndim == 2 and at.get(hashlib.sha1(np.ascontiguousarray(a.T).tobytes()).digest())
        if not wide and place is None and not turned:
            continue
        last = name
        if wide:
            first.insert(0, h.make_node('Cast', [name + '_half'], [name], to=T.FLOAT))
            last = name + '_half'
        if turned:
            first.insert(0, h.make_node('Transpose', [last + '_t'], [last], perm=[1, 0]))
            last, a, place = last + '_t', np.ascontiguousarray(a.T), turned
        t.CopyFrom(nh.from_array(a, last))
        if place is None:
            continue
        size = len(t.raw_data)
        t.ClearField('raw_data')
        t.data_location = T.EXTERNAL
        for k, v in (('location', os.path.basename(lender)), ('offset', str(place)), ('length', str(size))):
            e = t.external_data.add()
            e.key, e.value = k, v
    nodes = first + list(g.node)
    del g.node[:]
    g.node.extend(nodes)
    with open(out, 'wb') as f:
        f.write(m.SerializeToString())
    print(f'{os.path.basename(out)}: {os.path.getsize(out) / 1e6:.1f} MB')


if __name__ == '__main__':
    src, models = sys.argv[1:3]
    f16, f32, q8 = (os.path.join(models, n) for n in ('person-f16.onnx', 'person-f32.onnx', 'fast-240-q8.onnx'))
    with tempfile.TemporaryDirectory() as tmp:
        export(src, (240, 192), tmp)
        for size in (240, 192):
            base = os.path.join(tmp, f'base-{size}.onnx')
            onnx.save(lighten(onnx.load(os.path.join(tmp, f'raw-{size}.onnx')), size), base)
            borrow(fuse(base, True), f16, os.path.join(models, f'fast-{size}-f16.onnx'))
            borrow(fuse(base, False), f32, os.path.join(models, f'fast-{size}-f32.onnx'), halve=True)
            if size == 240:
                onnx.save(squeeze(base, tmp), q8)
                print(f'fast-240-q8.onnx: {os.path.getsize(q8) / 1e6:.1f} MB')
            if size == 192:
                borrow(squeeze(base, tmp), q8, os.path.join(models, 'fast-192-q8.onnx'))

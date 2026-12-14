"""Builds public/models/person-*.onnx from RF-DETR-Seg Small (Apache-2.0).

    pip install onnx onnxslim onnxconverter-common onnxruntime sympy
    curl -L -o seg-small.onnx https://huggingface.co/Younicorn/rf-detr-seg-small-ONNX/resolve/main/onnx/model.onnx
    python tools/build_models.py seg-small.onnx public/models

Changes to the published graph, none of which retrain it:
  * RGBA bytes go in, so the page never builds a float tensor.
  * Only the best person masks come out, so little is copied back from the GPU.
  * person-f16 computes in half precision, for GPUs that support it.
  * person-f32 computes in full precision but stores half-precision weights, for everything else.
"""
import os
import sys
import tempfile

import numpy as np
import onnx
import onnxslim
from onnx import TensorProto as T, helper as h, numpy_helper as nh
from onnxruntime.transformers import optimizer
from onnxruntime.transformers.fusion_options import FusionOptions

SIZE, PEOPLE = 384, 24


def wrap(model):
    g = model.graph

    def const(name, value, dtype):
        g.initializer.append(nh.from_array(np.array(value, dtype), name))
        return name

    i64 = np.int64
    mean = (np.array([.485, .456, .406], np.float32) * 255).reshape(1, 3, 1, 1)
    std = (np.array([.229, .224, .225], np.float32) * 255).reshape(1, 3, 1, 1)
    pre = [
        h.make_node('Cast', ['rgba'], ['in_f'], to=T.FLOAT),
        h.make_node('Slice', ['in_f', const('in_s', [0], i64), const('in_e', [3], i64), const('in_a', [3], i64)], ['in_rgb']),
        h.make_node('Transpose', ['in_rgb'], ['in_chw'], perm=[0, 3, 1, 2]),
        h.make_node('Sub', ['in_chw', const('in_m', mean, np.float32)], ['in_c']),
        h.make_node('Div', ['in_c', const('in_d', std, np.float32)], [g.input[0].name]),
    ]
    post = [
        h.make_node('Gather', ['logits', const('person', 1, i64)], ['out_p'], axis=2),
        h.make_node('TopK', ['out_p', const('out_k', [PEOPLE], i64)], ['score', 'out_i'], axis=1),
        h.make_node('Unsqueeze', ['out_i', const('out_u', [2], i64)], ['out_i2']),
        h.make_node('Expand', ['out_i2', const('out_x', [1, PEOPLE, 4], i64)], ['out_ib']),
        h.make_node('GatherElements', ['pred_boxes', 'out_ib'], ['boxes'], axis=1),
        h.make_node('Squeeze', ['out_i', const('out_z', [0], i64)], ['out_i1']),
        h.make_node('Gather', ['pred_masks', 'out_i1'], ['masks'], axis=1),
    ]
    nodes = pre + list(g.node) + post
    del g.node[:], g.input[:], g.output[:]
    g.node.extend(nodes)
    g.input.append(h.make_tensor_value_info('rgba', T.UINT8, [1, SIZE, SIZE, 4]))
    g.output.extend([
        h.make_tensor_value_info('score', T.FLOAT, [1, PEOPLE]),
        h.make_tensor_value_info('boxes', T.FLOAT, [1, PEOPLE, 4]),
        h.make_tensor_value_info('masks', T.FLOAT, [1, PEOPLE, SIZE // 4, SIZE // 4]),
    ])
    return model


def fuse(path, half):
    m = optimizer.optimize_model(path, model_type='vit', num_heads=6, hidden_size=384,
                                 optimization_options=FusionOptions('vit'), opt_level=0, use_gpu=True)
    if half:
        m.convert_float_to_float16(keep_io_types=True, op_block_list=['Resize', 'TopK', 'GridSample'])
    return onnxslim.slim(m.model)


def store_half(model):
    """Halve the download: weights are stored as float16 and widened once while loading."""
    g, casts = model.graph, []
    for t in g.initializer:
        if t.data_type != T.FLOAT:
            continue
        a = nh.to_array(t)
        if a.size < 1024 or np.abs(a).max() > 65000:
            continue
        name = t.name
        t.CopyFrom(nh.from_array(a.astype(np.float16), name + '_half'))
        casts.append(h.make_node('Cast', [name + '_half'], [name], to=T.FLOAT))
    nodes = casts + list(g.node)
    del g.node[:]
    g.node.extend(nodes)
    return model


if __name__ == '__main__':
    src, out = sys.argv[1:3]
    with tempfile.TemporaryDirectory() as tmp:
        base = os.path.join(tmp, 'base.onnx')
        onnx.save(wrap(onnx.load(src)), base)
        onnx.save(fuse(base, True), os.path.join(out, 'person-f16.onnx'))
        onnx.save(store_half(fuse(base, False)), os.path.join(out, 'person-f32.onnx'))

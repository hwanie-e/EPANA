"""Independent NumPy check of the supplied record. Does not call the JS engine.

Usage: python independent_reference.py "directory containing the five input files"
Writes JSON to stdout only. Original files are opened read-only.
"""
from pathlib import Path
from io import StringIO
import json
import struct
import sys
import numpy as np

p = Path(sys.argv[1])
raw_txt = np.loadtxt(p / '261121 PlexBKG_KG 0.4mMCa PhTx_10min_4.txt')
ms_txt = np.loadtxt(p / '261121 PlexBKG_KG 0.4mMCa PhTx_10min_4_ms.txt')
buf = (p / 'PlexB_KGKG 10 4.abf').read_bytes()
f = lambda offset: struct.unpack_from('<f', buf, offset)[0]
scale = f(244) / 32768 / f(922) / f(730) / f(1050)
y = np.frombuffer(buf, dtype='<i2', count=376600, offset=6144).astype(float)
y = y * scale + f(986) - f(1114)
sr = 2000
sigma = np.sqrt(np.log(2)) * sr / (2 * np.pi * 120)
lags = np.arange(-8, 9)
kernel = np.exp(-0.5 * (lags / sigma) ** 2)
kernel /= kernel.sum()
filtered = np.convolve(np.pad(y, 8, mode='edge'), kernel, 'valid')
baseline, trigger = -67.06, 13.91
above = filtered > baseline + trigger
starts = np.flatnonzero(above & ~np.r_[False, above[:-1]])
ends = np.flatnonzero(above & ~np.r_[above[1:], False])
complete = [(int(a), int(b)) for a, b in zip(starts, ends) if b < len(y) - 1]
peaks = np.array([a + np.argmax(filtered[a:b+1]) for a, b in complete])
saved_buf = (p / 'PlexB_KGKG 10 4Events.abf').read_bytes()
saved = np.frombuffer(saved_buf, dtype='<f4', count=44220, offset=4608).reshape(30, 1474)
matches = []
for i, peak in enumerate(peaks):
    # Independent per-sweep alignment: fixed 250 ms shape segment, constant offset.
    candidates = np.arange(max(8, int(peak)-300), int(peak)-100)
    rms = [np.std(filtered[j:j+500] - saved[i, :500]) for j in candidates]
    j = int(candidates[np.argmin(rms)])
    offset = float(np.mean(filtered[j:j+500] - saved[i, :500]))
    residual = filtered[j:j+500] - saved[i, :500] - offset
    matches.append(dict(event=i+1, source_start_s=j/sr,
        detected_peak_s=float(peak/sr), reference_peak_s=(j+int(np.argmax(saved[i])))/sr,
        rms_shape_error_mV=float(np.sqrt(np.mean(residual**2))),
        maximum_shape_error_mV=float(np.max(np.abs(residual))),
        recovered_peak_amp_mV=float(saved[i].max()+offset-baseline),
        calculated_peak_amp_mV=float(filtered[peak]-baseline)))
asc = np.loadtxt(StringIO((p / 'PlexB_KGKG 10 4.ASC').read_text().replace(',', '')))
strict = asc[asc[:, 2] >= 0.25]
result = dict(sample_count=len(y), sample_rate=sr,
    txt_ms_time_error_ms=float(np.max(abs(raw_txt[:, 0]*1000-ms_txt[:, 0]))),
    txt_ms_voltage_error_mV=float(np.max(abs(raw_txt[:, 1]-ms_txt[:, 1]))),
    txt_abf_max_error_mV=float(np.max(abs(raw_txt[:, 1]-y))),
    ejp_count=len(peaks), ejp_mean_mV=float(np.mean(filtered[peaks]-baseline)),
    incomplete_threshold_segments=int(len(starts)-len(complete)),
    ejp_waveform_matches=matches,
    reference_all=dict(count=len(asc),mean_mV=float(asc[:,2].mean()),frequency_hz=len(asc)/60),
    reference_strict=dict(count=len(strict),mean_mV=float(strict[:,2].mean()),frequency_hz=len(strict)/60),
    below_threshold_ids=asc[asc[:,2]<0.25,0].astype(int).tolist(),
    limitation='Original Clampfit Results table was not provided. Recovered reference EJP amplitude uses aligned saved sweeps, source voltage offset, and the displayed baseline -67.06 mV; it is not an independent export of Results Peak Amp.')
print(json.dumps(result, indent=2))

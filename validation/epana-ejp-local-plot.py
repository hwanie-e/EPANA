"""Plot saved local-baseline diagnostic windows; does not change analysis."""
import json
import sys
from pathlib import Path

project = Path(__file__).resolve().parents[2]
bundled = project / 'tmp' / 'ephys-plot-deps'
if bundled.exists():
    sys.path.insert(0, str(bundled))
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

folder = Path(__file__).resolve().parent
rows = json.loads((folder / 'epana-ejp-local-waveforms.json').read_text())
fig, axes = plt.subplots(5, 2, figsize=(15, 14), constrained_layout=True)
for ax, row in zip(axes.flat, rows):
    event = row['event']
    ax.plot(row['x'], row['raw'], color='#aaa', lw=.7, label='Raw')
    ax.plot(row['x'], row['filtered'], color='#16799b', lw=1, label='Gaussian 120 Hz')
    ax.axhline(event['detectionBaseline'], ls=':', color='#b97e25', label='Global detection baseline')
    ax.axhline(event['baseline'], ls='--', color='#208349', label='Local amplitude baseline')
    ax.axvline((event['onsetTime']-event['time'])*1000, color='#ac4ba3', alpha=.85, label='Detected rise onset')
    ax.axvspan((event['baselineStartTime']-event['time'])*1000, (event['baselineEndTime']-event['time'])*1000, color='#208349', alpha=.22, label='4 ms baseline window')
    ax.set_title(f"{row['name']}, {event['time']:.4f}s / amplitude {event['amplitude']:.3f} mV")
    ax.set_xlim(-70, 30)
    ax.set_xlabel('Time relative to peak (ms)')
    ax.set_ylabel('mV')
    ax.grid(alpha=.2)
axes.flat[0].legend(fontsize=7, loc='upper left')
fig.suptitle('EPANA individual EJP baseline: diagnostic examples, not manual-ground-truth validation', fontsize=13)
fig.savefig(folder / 'epana-ejp-local-waveforms.png', dpi=145)
print('Saved local-baseline diagnostic waveform figure.')

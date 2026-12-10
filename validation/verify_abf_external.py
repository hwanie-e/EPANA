"""Independent ABF export check with unmodified pyABF 2.3.8.

The optional validation/vendor dependency is used only by this check, not the app.
Run with the bundled Python; numpy is already available there.
"""
from pathlib import Path
import json
import sys
import numpy as np

folder = Path(__file__).resolve().parent
sys.path.insert(0, str(folder / 'vendor'))
import pyabf

source_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(
    'G:/@PHPind/@EP, Live imaging Raw data/Fig 0. PlexB mutant/'
    '261121 PlexBKG_KG, KG_B, B_B/261121 PlexBKG_KG 0.4mMCa PhTx_10min_4.txt')
export_path = folder / 'PlexB_KGKG_10_4_export.abf'
source = np.loadtxt(source_path)
abf = pyabf.ABF(export_path, cacheStimulusFiles=False)
abf.setSweep(0)
voltage_error = float(np.max(np.abs(abf.sweepY - source[:, 1])))
time_error = float(np.max(np.abs(abf.sweepX - source[:, 0])))
result = {
    'reader': 'pyABF',
    'reader_version': pyabf.__version__,
    'export_file': export_path.name,
    'abf_version': abf.abfVersionString,
    'channels': abf.channelCount,
    'sweeps': abf.sweepCount,
    'sample_count': int(abf.sweepY.size),
    'sample_rate_hz': abf.dataRate,
    'units': abf.sweepUnitsY,
    'duration_seconds': abf.dataLengthSec,
    'first_sample_seconds': float(abf.sweepX[0]),
    'last_sample_seconds': float(abf.sweepX[-1]),
    'maximum_voltage_error_mV': voltage_error,
    'maximum_time_error_seconds': time_error,
    'quantization_step_mV': float(abf._dataGain[0]),
}
assert result['channels'] == 1
assert result['sweeps'] == 1
assert result['sample_count'] == source.shape[0] == 376600
assert result['sample_rate_hz'] == 2000
assert result['units'] == 'mV'
assert result['abf_version'] == '1.8.4.0'
assert voltage_error <= result['quantization_step_mV'] / 2 + 1e-12
assert time_error < 1e-10
result['passed'] = True
print(json.dumps(result, indent=2))

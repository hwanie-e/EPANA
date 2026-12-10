"""Verify Ephys Review event ABF using unmodified pyABF 2.3.8.

Run v1.3-events-abf-generate.cjs first. No source file is modified.
The optional validation/vendor reader is not part of the application.
"""
from pathlib import Path
import json
import sys
import numpy as np

folder=Path(__file__).resolve().parent
sys.path.insert(0,str(folder/'vendor'))
import pyabf

expected=json.loads((folder/'v1.3-events-abf-expected.json').read_text(encoding='utf-8'))
abf=pyabf.ABF(folder/'v1.3-events-abf.abf',cacheStimulusFiles=False)
meta=expected['metadata']
assert abf.sweepCount==meta['sweepCount']==30
assert abf.channelCount==1
assert abf.nOperationMode==2
assert abf.abfVersionString=='1.8.4.0'
assert abf.dataRate==meta['sampleRate_Hz']==2000
errors=[]
amplitude_errors=[]
for i,(mapping,samples) in enumerate(zip(expected['sweeps'],expected['expectedSweeps'])):
    abf.setSweep(i)
    values=np.asarray(samples)
    assert abf.sweepUnitsY=='mV'
    assert len(abf.sweepY)==mapping['validSamples']==meta['samplesPerSweep']
    assert abf.sweepY[0]==0
    error=float(np.max(np.abs(abf.sweepY-values)))
    assert error<=meta['maximumQuantizationError_mV']+1e-12
    errors.append(error)
    j=mapping['peakIndex']-mapping['sourceStartIndex']
    measured=float(abf.sweepY[j])-mapping['baselineInSweep_mV']
    amplitude_error=abs(measured-mapping['amplitude_mV'])
    assert amplitude_error<=meta['maximumQuantizationError_mV']+1e-12
    amplitude_errors.append(amplitude_error)

reference_path=Path('G:/@PHPind/@EP, Live imaging Raw data/Fig 0. PlexB mutant/261121 PlexBKG_KG, KG_B, B_B/PlexB_KGKG 10 4Events.abf')
reference=pyabf.ABF(reference_path,cacheStimulusFiles=False)
tail_lengths=[]
for i in reference.sweepList:
    reference.setSweep(i)
    assert reference.sweepY[0]==0
    y=reference.sweepY
    changes=np.flatnonzero(y!=y[-1])
    tail_lengths.append(len(y)-1-int(changes[-1]) if len(changes) else len(y))
result={
    'reader':'pyABF','reader_version':pyabf.__version__,'passed':True,
    'export_file':'v1.3-events-abf.abf','abf_version':abf.abfVersionString,
    'operation_mode':abf.nOperationMode,'sweep_count':abf.sweepCount,
    'samples_per_sweep':meta['samplesPerSweep'],'sample_rate_hz':abf.dataRate,
    'units':abf.sweepUnitsY,'first_sample_zero_all_sweeps':True,
    'synthetic_padding_samples':sum(x['paddingSamples'] for x in expected['sweeps']),
    'maximum_voltage_error_mV':max(errors),
    'maximum_reconstructed_peak_amplitude_error_mV':max(amplitude_errors),
    'quantization_step_mV':meta['quantizationStep_mV'],
    'source_peak_amplitude_mean_mV':float(np.mean([x['amplitude_mV'] for x in expected['sweeps']])),
    'window_policy':meta['windowPolicy'],
    'original_reference':{
        'abf_version':reference.abfVersionString,'operation_mode':reference.nOperationMode,
        'sweep_count':reference.sweepCount,'samples_per_sweep':reference.sweepPointCount,
        'first_sample_zero_all_sweeps':True,'trailing_identical_sample_counts':tail_lengths,
        'interpretation':'Reference uses zero-aligned equal sweeps. Flat tails are consistent with Clampfit last-value padding. Export instead uses real neighboring filtered samples. New +5 mV trigger also changes window alignment; files are not expected to be byte-identical.',
    },
    'reader_timing_note':'pyABF displays synthetic ABF1 episodic times; original source sample indices are in the ABF synch array and exact original times are in companion mapping.',
}
(folder/'v1.3-events-abf-pyabf.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result,indent=2))

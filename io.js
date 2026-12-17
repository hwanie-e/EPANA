(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EphysIO = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ABF header definitions: Molecular Devices ABF SDK, documented by pyABF.
  // https://swharden.com/pyabf/abf1-file-format/
  // https://swharden.com/pyabf/abf2-file-format/
  const MAX_SAMPLES = 50000000;
  const fail = message => { throw new Error(message); };
  const finite = (v, name) => Number.isFinite(v) ? v : fail(name + ': 유효한 숫자가 아닙니다.');
  const positive = (v, name) => finite(v, name) > 0 ? v : fail(name + ': 0보다 커야 합니다.');
  function count(v, name, allowZero) {
    if (!Number.isSafeInteger(v) || v < (allowZero ? 0 : 1) || v > MAX_SAMPLES) fail(name + ': 지원하지 않는 크기입니다.');
    return v;
  }
  function recording(voltage, dt, options) {
    positive(dt, '샘플 간격'); count(voltage.length, '표본 수');
    const startTime = options.startTime || 0;
    const time = new Float64Array(voltage.length);
    for (let i = 0; i < voltage.length; i++) {
      finite(voltage[i], '전압'); time[i] = startTime + i * dt;
    }
    return Object.assign({name: '', voltage, time, sampleRate: 1 / dt, dt, startTime,
      duration: voltage.length * dt, channelName: 'Voltage', units: 'mV',
      sourceFormat: '', warnings: [], isContinuous: true}, options);
  }
  function parseText(text, options) {
    options = Object.assign({name: '', timeUnit: 's'}, options || {});
    let unit = options.timeUnit;
    if (unit === 'auto') {
      if (/_ms(?:\.[^.]+)?$/i.test(options.name)) unit = 'ms';
      else fail('TXT 시간 단위를 초(s) 또는 밀리초(ms)로 선택하세요. 파일 내용만으로 단위를 확정할 수 없습니다.');
    }
    if (unit !== 's' && unit !== 'ms') fail('TXT 시간 단위는 s 또는 ms여야 합니다.');
    const rows = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
    const times = [], values = [], lineNumbers = [];
    for (let line = 0; line < rows.length; line++) {
      const raw = rows[line].trim();
      if (!raw || raw.startsWith('#')) continue;
      const fields = raw.split(/\s+/);
      if (fields.length !== 2) fail('TXT ' + (line + 1) + '행: 시간과 mV 전압의 두 열이 필요합니다.');
      const t = Number(fields[0]), y = Number(fields[1]);
      if (!Number.isFinite(t) || !Number.isFinite(y)) fail('TXT ' + (line + 1) + '행에 숫자가 아닌 값이 있습니다.');
      times.push(t / (unit === 'ms' ? 1000 : 1)); values.push(y); lineNumbers.push(line+1);
      if (values.length > MAX_SAMPLES) fail('파일이 너무 큽니다. 최대 5천만 표본을 지원합니다.');
    }
    if (times.length < 2) fail('TXT에 최소 두 개의 측정점이 필요합니다.');
    // Anchor the sample interval at the START. A median across the file could
    // silently choose a later segment and discard/merge an earlier valid run.
    const dt = times[1] - times[0];
    if(dt<=0) fail('TXT 첫 두 측정점의 시간이 중복되거나 역전되었습니다. 연속 구간에 최소 두 개의 측정점이 필요합니다.');
    // Permit floating-point/text rounding, never interpolate missing/irregular samples.
    const tolerance = Math.max(dt * 0.001, 1e-10);
    // A lone unusually long first interval followed by an established shorter
    // cadence cannot safely establish sampling. It could be an initial gap or
    // a rate change after only two samples: do not guess and export a false dt.
    if(times.length>=5) {
      const next=times[2]-times[1],localTolerance=Math.max(Math.abs(next)*0.001,1e-10);
      if(next>0 && dt>=next*1.5 && Math.abs(times[3]-times[2]-next)<=localTolerance && Math.abs(times[4]-times[3]-next)<=localTolerance)
        fail('TXT 첫 시간 간격이 이후의 반복 간격보다 큽니다. 첫 측정점 뒤의 누락 또는 초기 샘플링 변경을 구분할 수 없어 분석을 중단했습니다. 첫 측정점부터 연속된 두 개 이상의 표본이 필요합니다.');
    }
    let kept=times.length,firstDiscontinuity=null;
    for (let i = 1; i < times.length; i++) {
      const delta=times[i]-times[i-1];
      if (delta<=0 || Math.abs(delta-dt)>tolerance) {
        kept=i;
        const sourcePreviousText=rows[lineNumbers[i-1]-1].trim().split(/\s+/)[0];
        const sourceText=rows[lineNumbers[i]-1].trim().split(/\s+/)[0];
        firstDiscontinuity={sampleIndex:i,sampleNumber:i+1,lineNumber:lineNumbers[i],previousLineNumber:lineNumbers[i-1],
          previousTime_s:times[i-1],time_s:times[i],interval_s:delta,expectedInterval_s:dt,
          reason:delta===0?'duplicate':delta<0?'backward':delta>dt?'gap':'interval-change',
          sourcePreviousTime:Number(sourcePreviousText),sourceTime:Number(sourceText),sourceInterval:Number(sourceText)-Number(sourcePreviousText),
          sourcePreviousTimeText:sourcePreviousText,sourceTimeText:sourceText};
        break;
      }
    }
    if(kept<2) fail('TXT 첫 연속 구간에 최소 두 개의 측정점이 필요합니다.');
    const continuity={policy:'first-contiguous-prefix',truncated:kept<times.length,
      originalSamples:times.length,keptSamples:kept,droppedSamples:times.length-kept,sourceTimeUnit:unit,dt_s:dt,
      samplingIntervalMethod:'first interval, checked for an isolated initial gap',firstDiscontinuity};
    const warnings=[];
    if(continuity.truncated) {
      const label={'gap':'시간 간격 증가','backward':'시간 역전','duplicate':'시간 중복','interval-change':'샘플 간격 변경'}[firstDiscontinuity.reason];
      warnings.push('TXT '+firstDiscontinuity.lineNumber+'행 ('+firstDiscontinuity.time_s+'초)에서 '+label+'가 처음 발견되어, 첫 측정점부터 연속된 '+kept.toLocaleString('en-US')+' / '+times.length.toLocaleString('en-US')+'개 표본만 사용합니다. 이후 '+continuity.droppedSamples.toLocaleString('en-US')+'개 표본은 분석과 ABF 출력에서 제외됩니다. 보간하거나 뒤 구간을 다시 연결하지 않습니다.');
    }
    const result = recording(Float64Array.from(values.slice(0,kept)), dt, {name: options.name,
      startTime: times[0], sourceFormat: 'TXT (' + unit + ')', timeUnit: unit,continuity,warnings});
    result.time = Float64Array.from(times.slice(0,kept));
    return result;
  }
  function binary(input) {
    if (input instanceof ArrayBuffer) return new DataView(input);
    if (ArrayBuffer.isView(input)) return new DataView(input.buffer, input.byteOffset, input.byteLength);
    fail('ABF 파일의 바이너리 데이터가 필요합니다.');
  }
  function reader(input) {
    const view = binary(input);
    function range(offset, size) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > view.byteLength)
        fail('ABF 파일이 잘렸거나 헤더의 데이터 위치가 잘못되었습니다.');
    }
    const get = (offset, size, fn) => { range(offset, size); return view[fn](offset, true); };
    const r = {view, range,
      i16:o=>get(o,2,'getInt16'), u16:o=>get(o,2,'getUint16'),
      i32:o=>get(o,4,'getInt32'), u32:o=>get(o,4,'getUint32'),
      f32:o=>get(o,4,'getFloat32'), u8:o=>get(o,1,'getUint8'),
      ascii:(o,n)=>{range(o,n);let s='';for(let i=0;i<n;i++)s+=String.fromCharCode(view.getUint8(o+i));return s;}
    };
    r.text = (o,n)=>r.ascii(o,n).replace(/\0.*$/s,'').trim();
    r.section = o => {
      const block=r.u32(o), size=r.u32(o+4), low=r.u32(o+8), high=r.u32(o+12);
      if (high) fail('매우 큰 ABF2 섹션은 지원하지 않습니다.');
      return {offset:block*512, size, count:low};
    };
    return r;
  }
  function voltageFactor(units) {
    const unit = units.replace(/\s/g, '').replace(/[µμ]/g,'u');
    if (unit === 'mV') return 1;
    if (unit === 'V') return 1000;
    if (unit === 'uV') return 0.001;
    fail('이 ABF 채널의 단위는 "' + units + '"입니다. 전압(mV/V/µV) 채널만 지원합니다.');
  }
  function chooseChannel(n, options) {
    if (!Number.isInteger(n) || n < 1 || n > 16) fail('ABF 채널 수가 잘못되었거나 지원 범위를 넘습니다.');
    if (n > 1 && !Object.prototype.hasOwnProperty.call(options, 'channel'))
      fail('다중 채널 ABF입니다. 분석할 전압 채널을 명시해야 합니다.');
    const channel = options.channel === undefined ? 0 : options.channel;
    if (!Number.isInteger(channel) || channel < 0 || channel >= n) fail('ABF 채널 번호가 유효하지 않습니다.');
    return channel;
  }
  function parseABF(input, options) {
    options = options || {};
    const r = reader(input); const signature = r.ascii(0,4);
    let h;
    if (signature === 'ABF ') h = header1(r, options);
    else if (signature === 'ABF2') h = header2(r, options);
    else fail('ABF1/ABF2 파일이 아닙니다.');
    count(h.points, 'ABF 표본 수'); positive(h.dt, 'ABF 샘플 간격');
    if (h.points % h.channels) fail('ABF 데이터 수가 채널 수와 맞지 않습니다.');
    if (h.format !== 0 && h.format !== 1) fail('ABF 데이터 형식은 int16 또는 float32여야 합니다.');
    if (![1,2,3,4,5].includes(h.mode)) fail('지원하지 않는 ABF 기록 모드입니다.');
    const bytes = h.format === 0 ? 2 : 4;
    r.range(h.dataOffset, h.points * bytes);
    const n = h.points / h.channels; const factor = voltageFactor(h.units);
    const voltage = new Float64Array(n);
    for (let i=0;i<n;i++) {
      const offset = h.dataOffset + (i*h.channels+h.channel)*bytes;
      voltage[i] = (h.format === 0 ? r.i16(offset)*h.gain+h.offset : r.f32(offset))*factor;
    }
    const result = recording(voltage, h.dt, {name:options.name || '', channelName:h.channelName,
      sourceFormat:h.version, isContinuous:h.mode===3, channelCount:h.channels,
      selectedChannel:h.channel, warnings:[], sourceUnits:h.units,
      dataFormat:h.format===0?'int16':'float32', quantizationStep:h.format===0?h.gain*factor:0});
    if (factor!==1) result.warnings.push(h.units + ' 단위를 mV로 변환했습니다.');
    if (h.channels>1) result.warnings.push('채널 ' + h.channel + '만 읽었습니다.');
    if (h.mode!==3) {
      let lengths=[];
      if (h.synchCount>0) {
        r.range(h.synchOffset,h.synchCount*8);
        for(let i=0;i<h.synchCount;i++) {
          let length=r.i32(h.synchOffset+i*8+4);
          if(h.mode===1 && h.synchTimeUnit!==0) length=length/h.synchTimeUnit;
          if(!Number.isSafeInteger(length)||length<=0||length%h.channels) fail('ABF sweep 길이가 잘못되었습니다.');
          lengths.push(length/h.channels);
        }
      } else {
        const episodes=count(h.episodes,'ABF sweep 수');
        if(n%episodes) fail('ABF sweep 길이를 결정할 수 없습니다.');
        lengths=Array(episodes).fill(n/episodes);
      }
      if(lengths.reduce((a,b)=>a+b,0)!==n) fail('ABF sweep 길이 합계와 실제 데이터 수가 일치하지 않습니다.');
      let position=0;
      result.sweeps=lengths.map(length=>{const s=voltage.slice(position,position+length);position+=length;return s;});
      result.warnings.push('분절된 sweep 파일입니다. 전체 시간축은 이어붙인 상대시간이며 원본 연속 기록 시간이 아닙니다.');
    }
    return result;
  }
  function header1(r, options) {
    r.range(0,2048);
    const version=r.f32(4), headerSize=version>=1.6?6144:2048;
    if(version<1 || version>=2) fail('지원하지 않는 ABF1 버전입니다.');
    r.range(0,headerSize);
    const channels=r.i16(120), channel=chooseChannel(channels,options);
    const adc=r.i16(410+2*channel);
    if(adc<0||adc>=16) fail('ABF 채널 매핑이 유효하지 않습니다.');
    if(r.i16(14)!==0) fail('시작 부분에 무시된 표본이 있는 ABF1 파일은 현재 지원하지 않습니다.');
    if(r.f32(126)!==0) fail('기록 중 샘플 간격이 바뀌는 ABF1 파일은 지원하지 않습니다.');
    let gain=1;
    const format=r.i16(100);
    if(format===0) {
      gain=positive(r.f32(244),'ADC range')/positive(r.i32(252),'ADC resolution');
      for(const o of [922,1050,730]) gain/=positive(r.f32(o+adc*4),'ABF gain');
      if(version>=1.6&&r.i16(4512+adc*2)===1) gain/=positive(r.f32(4576+adc*4),'Telegraph gain');
    }
    const dataOffset=r.i32(40)*512;
    if(dataOffset<headerSize) fail('ABF 데이터 위치가 헤더 내부를 가리킵니다.');
    return {points:r.i32(10),channels,channel,format,dataOffset,
      gain,offset:r.f32(986+adc*4)-r.f32(1114+adc*4),
      units:r.text(602+adc*8,8),channelName:r.text(442+adc*10,10),
      dt:positive(r.f32(122),'ABF 샘플 간격')*channels/1e6,mode:r.i16(8),
      episodes:r.i32(16),synchOffset:r.i32(92)*512,synchCount:r.i32(96),
      synchTimeUnit:r.f32(130),version:'ABF '+version.toFixed(2)};
  }
  function header2(r, options) {
    r.range(0,512);
    const protocol=r.section(76), adcSection=r.section(92), strings=r.section(220),data=r.section(236),synch=r.section(316);
    if(!protocol.offset||protocol.size<208||protocol.count!==1||adcSection.size<82||!adcSection.offset) fail('ABF2 헤더 섹션이 유효하지 않습니다.');
    r.range(protocol.offset,208);
    const p=protocol.offset;
    if(r.u8(p+6)!==0) fail('압축된 ABF2 파일은 지원하지 않습니다.');
    const channels=adcSection.count,channel=chooseChannel(channels,options),a=adcSection.offset+adcSection.size*channel;
    r.range(a,82);
    if(!strings.offset || !strings.size) fail('ABF2 채널 단위 정보가 없습니다.');
    const raw=r.ascii(strings.offset,strings.size);
    const start=raw.lastIndexOf('\0\0');
    if(start<0) fail('ABF2 문자열 테이블을 해석할 수 없습니다.');
    const indexed=raw.slice(start).split('\0').slice(1).map(s=>s.trim());
    const channelName=indexed[r.i32(a+74)],units=indexed[r.i32(a+78)];
    if(!units) fail('ABF2 채널 단위 정보가 없습니다.');
    const format=r.u16(30);
    let gain=1;
    if(format===0) {
      gain=positive(r.f32(p+110),'ADC range')/positive(r.i32(p+118),'ADC resolution');
      for(const o of [40,48,28]) gain/=positive(r.f32(a+o),'ABF gain');
      if(r.i16(a+2)===1) gain/=positive(r.f32(a+6),'Telegraph gain');
    }
    if(data.size!==(format===0?2:4) || !data.offset) fail('ABF2 데이터 섹션이 유효하지 않습니다.');
    const version=[7,6,5,4].map(o=>r.u8(o)).join('.');
    return {points:data.count,channels,channel,format,dataOffset:data.offset,
      gain,offset:r.f32(a+44)-r.f32(a+52),units,channelName:channelName||'Voltage',
      dt:positive(r.f32(p+2),'ABF 샘플 간격')/1e6,mode:r.i16(p),episodes:r.u32(12),
      synchOffset:synch.offset,synchCount:synch.count,synchTimeUnit:r.f32(p+14),version:'ABF '+version};
  }
  function parseASC(text) {
    const events=[]; const ids=new Set();
    const lines=String(text).replace(/^\uFEFF/,'').split(/\r?\n/);
    for(let line=0;line<lines.length;line++) {
      const raw=lines[line].trim(); if(!raw)continue;
      const fields=raw.split(/\s+/).map(x=>Number(x.replace(/,/g,'')));
      if(fields.length!==18||fields.some(x=>!Number.isFinite(x))) fail('ASC '+(line+1)+'행: MiniAnalysis의 숫자 18열 형식이 필요합니다.');
      const id=fields[0];
      if(!Number.isInteger(id)||id<1||ids.has(id))fail('ASC 이벤트 번호가 유효하지 않거나 중복되었습니다.');
      if(fields[1]<0||fields[2]<0) fail('ASC 시간 또는 진폭이 음수입니다.');
      ids.add(id);
      events.push({id,time:fields[1]/1000,amplitude:fields[2],baseline:fields[6],
        accepted:true,source:'reference',riseMs:fields[3],decayMs:fields[4],area:fields[5]});
    }
    if(!events.length)fail('ASC에 이벤트가 없습니다.');
    return events.sort((a,b)=>a.time-b.time||a.id-b.id);
  }
  function writeABF(rec) {
    if(!rec || !rec.voltage || rec.isContinuous===false) fail('ABF 출력에는 연속 기록 한 개가 필요합니다.');
    if(rec.units && rec.units!=='mV')fail('ABF 출력 전압 단위는 mV여야 합니다.');
    const n=count(rec.voltage.length,'ABF 출력 표본 수');
    const dt=positive(rec.dt || 1/rec.sampleRate,'샘플 간격');
    if(Math.abs(rec.startTime||0)>Math.max(1e-10,dt*1e-6))fail('ABF는 상대시간 0초부터 저장됩니다. 0초에서 시작하는 원본 TXT를 사용하세요.');
    let maxAbs=0;
    for(let i=0;i<n;i++) {
      const y=finite(rec.voltage[i],'출력 전압'); maxAbs=Math.max(maxAbs,Math.abs(y));
      if(rec.time && Math.abs(rec.time[i]-i*dt)>Math.max(1e-9,dt*0.001))fail('출력 시간 간격이 일정하지 않습니다.');
    }
    // Use a power-of-two full scale so its float32 header is exact; this makes
    // the quantization bound simple and avoids scale rounding at the endpoints.
    const fullScale=Math.pow(2,Math.ceil(Math.log2(Math.max(maxAbs*32768/32767,1))));
    if(!Number.isFinite(fullScale)||fullScale>Math.pow(2,100))fail('ABF로 저장할 전압 범위를 벗어났습니다.');
    const scale=fullScale/32768;
    const header=6144,size=header+Math.ceil(n*2/512)*512;
    const buffer=new ArrayBuffer(size),v=new DataView(buffer),u=new Uint8Array(buffer);
    const i16=(o,x)=>v.setInt16(o,x,true),i32=(o,x)=>v.setInt32(o,x,true),f32=(o,x)=>v.setFloat32(o,x,true);
    const put=(o,len,text)=>{for(let i=0;i<len;i++)u[o+i]=i<text.length&&text.charCodeAt(i)<128?text.charCodeAt(i):32;};
    put(0,4,'ABF '); f32(4,1.84); i16(8,3); i32(10,n); i32(16,1);
    const now=new Date(); i32(20,now.getFullYear()*10000+(now.getMonth()+1)*100+now.getDate());
    i32(24,now.getHours()*3600+now.getMinutes()*60+now.getSeconds());
    f32(32,1.84);i16(36,1);i32(40,12);i16(100,0);i16(120,1);f32(122,dt*1e6);
    if(!Number.isFinite(v.getFloat32(122,true))||v.getFloat32(122,true)<=0)fail('ABF로 저장할 샘플 간격 범위를 벗어났습니다.');
    if(Math.abs(v.getFloat32(122,true)/1e6-dt)>dt*1e-6)fail('ABF 출력 샘플 간격 정밀도가 부족합니다.');
    f32(134,n*dt);i32(138,n);i32(146,1);i32(150,1);i32(154,1);
    i16(200,1);i16(204,1);i32(218,8192);i32(222,1);i16(230,1);
    f32(244,fullScale);f32(248,10);i32(252,32768);i32(256,32768);i16(260,1);
    put(294,16,'EPANA');put(310,56,rec.continuity&&rec.continuity.truncated?'PREFIX ONLY: '+n+'/'+rec.continuity.originalSamples+' samples; unfiltered.':'Raw voltage export; Gaussian filter is NOT applied.');
    i16(366,now.getMilliseconds());
    for(let c=0;c<16;c++) {
      i16(378+2*c,c);i16(410+2*c,c===0?0:-1);put(442+c*10,10,c===0?'Voltage':'AI #'+c);
      put(602+c*8,8,'mV');for(const o of [730,794,922,1050,4576])f32(o+4*c,1);
      f32(1178+4*c,100000);f32(4640+4*c,100000);
    }
    for(let c=0;c<4;c++){f32(2074+4*c,1);put(1306+10*c,10,'AO #'+c);put(1346+8*c,8,'mV');}
    i32(2034,6144);put(5154,128,'EPANA: unfiltered mV data, ABF1.84 integer, gap-free.'+(rec.continuity&&rec.continuity.truncated?' PREFIX ONLY '+n+'/'+rec.continuity.originalSamples+'; stopped at first time discontinuity.':''));
    i16(5798,1);
    for(let i=0;i<n;i++) {
      const value=Math.round(rec.voltage[i]/scale);
      if(value< -32768||value>32767)fail('ABF 출력 중 전압 범위를 초과했습니다.');
      i16(header+2*i,value);
    }
    return buffer;
  }
  function writeEventABF(rec, filteredVoltage, events, options) {
    options = Object.assign({cutoffHz:120}, options || {});
    if(!rec || !rec.voltage || rec.isContinuous===false) fail('EJP ABF 출력에는 원본 연속 기록이 필요합니다.');
    if(rec.units && rec.units!=='mV') fail('EJP ABF 출력 전압 단위는 mV여야 합니다.');
    const n=count(rec.voltage.length,'원본 표본 수');
    const endExclusiveIndex=options.endExclusiveIndex===undefined?n:options.endExclusiveIndex;
    if(!Number.isSafeInteger(endExclusiveIndex)||endExclusiveIndex<1||endExclusiveIndex>n) fail('EJP 출력 끝 경계는 원본 범위의 양의 정수 표본 번호여야 합니다.');
    const dt=positive(rec.dt || 1/rec.sampleRate,'샘플 간격');
    const t0=rec.startTime==null?0:finite(rec.startTime,'기록 시작 시간');
    const cutoffHz=positive(options.cutoffHz,'EJP 필터 주파수');
    if(cutoffHz>=1/(2*dt)) fail('EJP 필터 주파수는 Nyquist 주파수보다 낮아야 합니다.');
    if(rec.sampleRate!=null && Math.abs(positive(rec.sampleRate,'샘플링 주파수')*dt-1)>1e-6) fail('샘플 간격과 샘플링 주파수가 다릅니다.');
    if(!filteredVoltage || filteredVoltage.length!==n) fail('전체 기록에 적용한 EJP 필터 파형이 필요합니다.');
    if(rec.time && rec.time.length!==n) fail('기록 시간과 전압의 표본 수가 다릅니다.');
    for(let i=0;i<n;i++) {
      finite(filteredVoltage[i],'필터 전압');
      if(rec.time && (!Number.isFinite(rec.time[i]) || Math.abs(rec.time[i]-(t0+i*dt))>Math.max(1e-9,dt*0.001))) fail('EJP 출력 시간 간격이 일정하지 않습니다.');
    }
    if(!Array.isArray(events)) fail('EJP 이벤트 목록이 필요합니다.');
    if(events.some(e=>!e || typeof e.accepted!=='boolean')) fail('EJP 이벤트 포함 여부가 유효하지 않습니다.');
    const selected=events.filter(e=>e.accepted).slice();
    if(!selected.length) fail('포함된 EJP 이벤트가 없어 Events ABF를 저장할 수 없습니다.');
    const ids=new Set();
    const index=(v,label,allowEnd)=>{
      if(!Number.isSafeInteger(v)||v<0||v>(allowEnd?n:n-1)) fail(label+': 원본 범위의 표본 번호가 필요합니다.');
      return v;
    };
    for(const e of selected) {
      if(e.id==null || ids.has(String(e.id))) fail('EJP 이벤트 번호가 없거나 중복되었습니다.');
      ids.add(String(e.id));
      const start=index(e.traceStartIndex,'EJP 시작 표본'),end=index(e.traceEndIndex,'EJP 끝 표본',true);
      const trigger=index(e.startIndex,'EJP trigger 표본'),peak=index(e.peakIndex,'EJP peak 표본');
      const stop=index(e.endIndex,'EJP threshold 종료 표본',true);
      if(end<=start || trigger<start || peak<trigger || peak>=stop || stop>end) fail('EJP 추출 구간이 trigger와 peak를 포함하지 않습니다.');
      if(end>endExclusiveIndex) fail('EJP 추출 구간이 출력 끝 경계를 넘습니다. 다시 분석하세요.');
      if(e.amplitudeSource!=='filtered') fail('EJP Events ABF에는 필터 파형으로 측정한 이벤트가 필요합니다.');
      const baseline=finite(e.baseline,'EJP baseline'),amplitude=finite(e.amplitude,'EJP 진폭');
      if(Math.abs(filteredVoltage[peak]-baseline-amplitude)>1e-6) fail('EJP 측정값과 필터 파형이 일치하지 않습니다. 다시 분석하세요.');
    }
    selected.sort((a,b)=>a.startIndex-b.startIndex || a.peakIndex-b.peakIndex || String(a.id).localeCompare(String(b.id)));
    // Clampfit's reference Events file uses equal-length, first-sample-zeroed
    // sweeps. Keep every requested sample, but extend shorter windows with REAL
    // neighboring filtered data instead of repeating the last value as padding.
    // At the allowed source end, extend left. Mapping records these extensions.
    const sweepSamples=selected.reduce((m,e)=>Math.max(m,e.traceEndIndex-e.traceStartIndex),0);
    const total=count(sweepSamples*selected.length,'EJP 출력 표본 수');
    const joined=new Float64Array(total),sweeps=[];
    selected.forEach((e,k)=>{
      const start=Math.min(e.traceStartIndex,endExclusiveIndex-sweepSamples),end=start+sweepSamples;
      const offset=filteredVoltage[start];
      for(let j=0;j<sweepSamples;j++) joined[k*sweepSamples+j]=filteredVoltage[start+j]-offset;
      sweeps.push({
        sweep:k+1,id:e.id,sourceStartIndex:start,sourceEndIndex:end,
        requiredStartIndex:e.traceStartIndex,requiredEndIndex:e.traceEndIndex,
        sourceStartTime_s:t0+start*dt,sourceEndTimeExclusive_s:t0+end*dt,
        sourceLastSampleTime_s:t0+(end-1)*dt,validSamples:sweepSamples,paddingSamples:0,
        extensionBeforeSamples:e.traceStartIndex-start,extensionAfterSamples:end-e.traceEndIndex,
        triggerIndex:e.startIndex,peakIndex:e.peakIndex,
        triggerTime_s:t0+e.startIndex*dt,peakTime_s:t0+e.peakIndex*dt,
        triggerInSweep_s:(e.startIndex-start)*dt,peakInSweep_s:(e.peakIndex-start)*dt,
        zeroOffset_mV:offset,baseline_mV:e.baseline,baselineInSweep_mV:e.baseline-offset,
        peak_mV:filteredVoltage[e.peakIndex],peakInSweep_mV:filteredVoltage[e.peakIndex]-offset,
        amplitude_mV:e.amplitude,
        baselineMethod:e.baselineMethod||'unspecified',
        detectionBaseline_mV:Number.isFinite(e.detectionBaseline)?e.detectionBaseline:null,
        onsetIndex:Number.isInteger(e.onsetIndex)?e.onsetIndex:null,
        onsetTime_s:Number.isInteger(e.onsetIndex)?t0+e.onsetIndex*dt:null,
        onsetInSweep_s:Number.isInteger(e.onsetIndex)?(e.onsetIndex-start)*dt:null,
        baselineStartIndex:Number.isInteger(e.baselineStartIndex)?e.baselineStartIndex:null,
        baselineEndIndex:Number.isInteger(e.baselineEndIndex)?e.baselineEndIndex:null,
        baselineStartTime_s:Number.isInteger(e.baselineStartIndex)?t0+e.baselineStartIndex*dt:null,
        baselineEndTimeExclusive_s:Number.isInteger(e.baselineEndIndex)?t0+e.baselineEndIndex*dt:null,
        baselineNoise_mV:Number.isFinite(e.baselineNoise)?e.baselineNoise:null,
        baselineSlope_mV_per_ms:Number.isFinite(e.baselineSlope)?e.baselineSlope:null,
        flags:Array.isArray(e.flags)?e.flags.slice():[],
      });
    });
    // Reuse the proven int16 scaling/header writer, then describe the stored
    // samples as fixed episodic events and append their actual source positions.
    const raw=writeABF({voltage:joined,dt,startTime:0,units:'mV',isContinuous:true});
    const synchOffset=raw.byteLength,synchBytes=Math.ceil(sweeps.length*8/512)*512;
    const buffer=new ArrayBuffer(synchOffset+synchBytes),bytes=new Uint8Array(buffer);
    bytes.set(new Uint8Array(raw));
    const v=new DataView(buffer),i16=(o,x)=>v.setInt16(o,x,true),i32=(o,x)=>v.setInt32(o,x,true),f32=(o,x)=>v.setFloat32(o,x,true);
    const put=(o,len,text)=>{for(let i=0;i<len;i++)bytes[o+i]=i<text.length&&text.charCodeAt(i)<128?text.charCodeAt(i):32;};
    i16(8,2);i32(16,sweeps.length);i32(92,synchOffset/512);i32(96,sweeps.length);
    f32(130,0);f32(134,n*dt);i32(138,sweepSamples);i32(146,sweeps.length);
    const offsets=sweeps.map(s=>s.triggerIndex-s.sourceStartIndex);
    // A single header pretrigger value cannot encode differing boundary shifts.
    // Exact per-event trigger positions are retained in the companion mapping.
    i32(142,offsets.every(x=>x===offsets[0])?offsets[0]:0);
    f32(1178,cutoffHz);f32(4640,cutoffHz);
    put(310,56,(rec.continuity&&rec.continuity.truncated?'PREFIX ONLY; ':'')+'Filtered EJP; first sample zero; see mapping.');
    put(5154,128,'EPANA EJP; Gaussian '+cutoffHz+' Hz; first-sample zero; real-data extension; timing/baseline in mapping JSON.'+(rec.continuity&&rec.continuity.truncated?' PREFIX ONLY.':''));
    sweeps.forEach((s,k)=>{i32(synchOffset+8*k,s.sourceStartIndex);i32(synchOffset+8*k+4,sweepSamples);});
    const quantizationStep_mV=v.getFloat32(244,true)/v.getInt32(252,true);
    return {buffer,sweeps,metadata:{
      format:'ABF1.84',operationMode:2,sourceName:rec.name||'',sourceFormat:rec.sourceFormat||'',
      sourceContinuity:rec.continuity?JSON.parse(JSON.stringify(rec.continuity)):null,
      sourceStartTime_s:t0,sourceSamples:n,sampleRate_Hz:1/dt,dt_s:dt,units:'mV',
      ...(options.endExclusiveIndex===undefined?{}:{endExclusiveIndex,endTimeExclusive_s:t0+endExclusiveIndex*dt}),
      filter:{type:'Gaussian normalized symmetric FIR',cutoffHz},sweepCount:sweeps.length,
      excludedCount:events.length-sweeps.length,samplesPerSweep:sweepSamples,
      sweepDuration_s:sweepSamples*dt,quantizationStep_mV,maximumQuantizationError_mV:quantizationStep_mV/2,
      windowPolicy:'Keep each requested window; extend shorter windows with real filtered data to a common length, shifting left only at the '+(options.endExclusiveIndex===undefined?'recording end':'allowed source end')+'. No synthetic padding.',
      zeroAlignment:'Subtract first filtered sample of each exported sweep; add zeroOffset_mV to recover filtered voltage.',
      amplitudeDefinition:'peakInSweep_mV - baselineInSweep_mV; zero-aligned peak alone is not the analysis amplitude.',
      timeMapping:'Synch starts are sample indices relative to source recording start. Use companion sweep mapping for original times; readers may display synthetic episodic times.',
    }};
  }
  return {parseText,parseABF,parseASC,writeABF,writeEventABF};
});

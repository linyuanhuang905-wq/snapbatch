(() => {
  'use strict'
  const $ = id => document.getElementById(id)
  const { computeTargetDimensions, computeTileGrid, formatOutputFilename, pickQualityForMaxBytes } = window.ImageToolboxCore
  const { ui, preset, sizes } = $('studio').dataset
  const t = JSON.parse(ui), initial = JSON.parse(preset), dimensions = JSON.parse(sizes)
  const formats = { jpg:'image/jpeg', png:'image/png', webp:'image/webp' }
  const radio = name => document.querySelector(`input[name="${name}"]:checked`).value
  const select = (name,value) => { document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true }
  const text = (id,value) => { $(id).textContent = value }
  const show = (id,visible) => { $(id).hidden = !visible }
  const report = msg => { text('status',msg); show('status',!!msg) }
  const notice = msg => { text('notice',msg); show('notice',!!msg) }
  const sizeLabel = bytes => (bytes/1000).toLocaleString(document.documentElement.lang,{maximumFractionDigits:2})+' '+t.unit
  const samples = Object.entries(window.SnapSamples)
  document.querySelectorAll('.prints img').forEach((img,i) => { img.src = 'data:image/jpeg;base64,'+samples[i][1] })

  let queue = [], index = 0, before = false, output, busy = false
  let timer, revision = 0, rendering = Promise.resolve()
  function reset() {
    const logo = initial.mark==='logo'
    const values = { ...initial, start:1, size:logo?22:7, opacity:logo?90:45, color:'#ffffff', text:'© SnapBatch', logo:'' }
    for (const [id,value] of Object.entries(values)) {
      if (id==='format') select('format',value)
      else if (typeof value==='boolean') $(id).checked = value
      else $(id).value = value
    }
    select('position',8)
    refresh()
  }
  function settings() {
    const format = radio('format'), mark = $('mark').value, resize = $('resize').value
    const rename = $('rename').checked
    const [width,height] = dimensions[resize] || [+$('width').value,+$('height').value]
    return {
      format, mark, resize, width, height, fit:$('fit').value,
      quality:+$('quality').value / 100,
      max:format!=='png' && $('enableLimit').checked ? +$('limit').value*1000 : null,
      position:+radio('position'), logo:$('logo').files[0], color:$('color').value,
      size:+$('size').value/100, opacity:+$('opacity').value/100, text:$('text').value.trim(),
      mode:rename ? 'custom' : 'keep', prefix:$('prefix').value, start:+$('start').value
    }
  }
  function names(s) {
    const usedNames = new Set()
    return queue.map(({file},i) => {
      const name = formatOutputFilename(file.name,i,{...s,usedNames},s.format)
      usedNames.add(name.toLowerCase())
      return name
    })
  }
  function validation(s) {
    if (s.mark==='logo' && (!s.logo || s.logo.type!=='image/png')) return t.needsLogo
    if ((s.mark==='tile'||s.mark==='single') && !s.text ||
        s.max!==null && !$('limit').validity.valid ||
        s.mode==='custom' && !$('start').validity.valid ||
        s.resize==='custom' && (!$('width').validity.valid || s.fit!=='width' && !$('height').validity.valid)) return t.bad
    return ''
  }
  function sync(s) {
    const custom = s.resize==='custom', lossless = s.format==='png'
    show('dimensions',custom)
    show('fit',s.resize!=='original')
    $('height').disabled = s.fit==='width'
    show('markText',s.mark==='tile'||s.mark==='single')
    show('logoUpload',s.mark==='logo')
    show('position',s.mark==='single'||s.mark==='logo')
    show('appearance',s.mark!=='none')
    show('naming',s.mode==='custom')
    show('lossless',lossless)
    $('quality').parentElement.hidden = lossless
    document.querySelector('.limitRow').hidden = lossless
    $('limit').disabled = !$('enableLimit').checked
    for (const id of ['quality','opacity','size']) {
      const el = $(id)
      el.previousElementSibling.value = el.value+'%'
      el.style.setProperty('--fill',(el.value-el.min)/(el.max-el.min)*100+'%')
    }
    text('resizeValue',s.resize==='original' ? t.original : s.fit==='width' ? s.width+' px' : s.width+' × '+s.height)
    text('watermarkValue',t[s.mark])
    text('formatValue',(s.format==='webp'?'WebP':s.format.toUpperCase()) + (s.max ? ' · '+sizeLabel(s.max) : lossless ? '' : ' · '+$('quality').value+'%'))
    text('renameValue',s.mode==='keep'? t.keep : s.prefix+String(s.start).padStart(3,'0'))
  }

  function paintMark(ctx,w,h,s,logo) {
    if (s.mark==='none') return
    ctx.save()
    ctx.globalAlpha = s.opacity
    ctx.fillStyle = s.color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.shadowBlur = Math.max(1, Math.min(w,h)/500)
    ctx.shadowColor = 'rgba(0,0,0,0.55)'
    const short = Math.min(w,h)
    const font = Math.max(1,short*s.size)
    ctx.font = `600 ${font}px system-ui, sans-serif`
    const line = ctx.measureText(s.text).width
    if (s.mark==='tile') {
      const step = Math.max(1,Math.ceil(Math.max(w,h)/100), Math.ceil(Math.min(short*.78,line)+font*1.4))
      ctx.translate(w/2,h/2)
      ctx.rotate(-Math.PI/6)
      ctx.translate(-w/2,-h/2)
      for (const {x,y} of computeTileGrid(w,h,step)) ctx.fillText(s.text,x,y,Math.min(short*.78,step*.88))
    } else {
      const pad = short*.04
      const scale = logo && Math.min(w*s.size/logo.width,(h-2*pad)/logo.height)
      const mw = logo ? logo.width*scale : Math.min(line,w-2*pad)
      const mh = logo ? logo.height*scale : font
      const x = pad+(w-2*pad-mw)*(s.position%3)/2
      const y = pad+(h-2*pad-mh)*Math.floor(s.position/3)/2
      if (logo) ctx.drawImage(logo,x,y,mw,mh)
      else ctx.fillText(s.text,x+mw/2,y+mh/2,mw)
    }
    ctx.restore()
  }
  async function processImage(file,s) {
    const image = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    let logo
    try {
      const r = computeTargetDimensions(image.width,image.height,{...s,mode:s.resize})
      const {width:w,height:h} = r
      if (w>16384 || h>16384 || w*h>50e6) throw Error(t.bad)
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      ctx.imageSmoothingQuality = 'high'
      if (s.format==='jpg' || (s.resize!=='original' && s.fit==='contain')) {
        ctx.fillStyle = 'white'
        ctx.fillRect(0,0,w,h)
      }
      ctx.drawImage(image,r.sx,r.sy,r.sw,r.sh,r.dx,r.dy,r.dw,r.dh)
      if (s.mark==='logo') logo = await createImageBitmap(s.logo)
      paintMark(ctx,w,h,s,logo)
      const mime = formats[s.format]
      const encode = q => new Promise((resolve,reject) =>
        canvas.toBlob(b => b?.type===mime ? resolve(b) : reject(Error(t.fail)),mime,q))
      return await pickQualityForMaxBytes(encode,s.max,s.quality)
    } finally {
      image.close()
      logo?.close()
      canvas.width = 0
    }
  }
  function display(bitmap,name,size) {
    const canvas = $('canvas')
    const scale = Math.min(1,1800/Math.max(bitmap.width,bitmap.height))
    canvas.width = Math.max(1,Math.round(bitmap.width*scale))
    canvas.height = Math.max(1,Math.round(bitmap.height*scale))
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height)
    canvas.setAttribute('aria-label',before?t.before:t.after)
    text('filename',name)
    text('metrics',bitmap.width+' × '+bitmap.height+' · '+sizeLabel(size))
    show('canvas',true)
  }
  async function preview(ticket,file,s,issue) {
    if (ticket!==revision) return
    try {
      if (!before) {
        if (issue) return notice(issue)
        const candidate = await processImage(file,s)
        if (ticket!==revision) return
        output = { ...candidate, name:names(s)[index] }
      }
      const blob = before ? file : output.blob
      const bitmap = await createImageBitmap(blob)
      try {
        if (ticket!==revision) return
        display(bitmap,before?file.name:output.name,blob.size)
        $('save').disabled = before || !output.fits
        notice(!before && !output.fits ? t.over : '')
      } finally { bitmap.close() }
    } catch (err) {
      if (ticket===revision) notice(err.message===t.bad ? t.bad : t.fail)
    }
  }
  function refresh() {
    const s = settings(), issue = validation(s)
    sync(s)
    const ticket = ++revision
    clearTimeout(timer)
    output = null
    $('save').disabled = true
    $('zip').disabled = busy || !queue.length || !!issue
    $('before').setAttribute('aria-pressed',before)
    $('after').setAttribute('aria-pressed',!before)
    if (!queue.length) return
    const file = queue[index].file
    text('filename',file.name)
    text('metrics','')
    notice(t.wait)
    show('canvas',false)
    // Serialize full-resolution encodes and discard obsolete previews.
    timer = setTimeout(() => {
      rendering = rendering.then(()=>preview(ticket,file,s,issue))
    },130)
  }

  function updateQueue() {
    before = false
    const hasFiles = !!queue.length
    for (const id of ['preview','add','moreFolder','clear','thumbs']) show(id,hasFiles)
    show('drop',!hasFiles)
    show('empty',!hasFiles)
    text('count',queue.length)
    $('thumbs').replaceChildren(...queue.map(({file,url},i) => {
      const item = document.createElement('div')
      const button = document.createElement('button')
      const img = document.createElement('img')
      img.src = url
      img.alt = file.name
      img.loading = 'lazy'
      button.title = file.name
      button.append(img)
      button.setAttribute('aria-pressed',index===i)
      button.onclick = () => {
        $('thumbs').children[index].firstChild.setAttribute('aria-pressed',false)
        button.setAttribute('aria-pressed',true)
        index = i
        before = false
        refresh()
      }
      const remove = document.createElement('button')
      remove.className='remove'
      remove.setAttribute('aria-label',t.remove+' '+file.name)
      remove.textContent = '×'
      remove.onclick = () => {
        URL.revokeObjectURL(url)
        queue.splice(i,1)
        index = Math.max(0,Math.min(queue.length-1,index-(i<index?1:0)))
        report('')
        updateQueue()
      }
      item.append(button,remove)
      return item
    }))
    refresh()
  }
  function addFiles(files) {
    if (busy) return
    const accepted = Array.from(files).filter(file => Object.values(formats).includes(file.type) || !file.type && /\.(png|jpe?g|webp)$/i.test(file.name))
    report(!files.length ? t.support : accepted.length<files.length ? t.skipped+' · '+(files.length-accepted.length) : '')
    for (const file of accepted) queue.push({file,url:URL.createObjectURL(file)})
    updateQueue()
  }
  // Chromium directory readers may return only the first 100 entries per call.
  async function collect(entry,files) {
    if (entry.isFile) files.push(await new Promise((resolve,reject)=>entry.file(resolve,reject)))
    else if (entry.isDirectory) {
      const reader = entry.createReader()
      for (;;) {
        const entries = await new Promise((resolve,reject)=>reader.readEntries(resolve,reject))
        if (!entries.length) break
        for (const child of entries) await collect(child,files)
      }
    }
  }
  for (const type of ['dragover','dragleave','drop']) document.addEventListener(type,async event=>{
    event.preventDefault()
    $('workspace').classList.toggle('dragging',type==='dragover' && !busy)
    if (type!=='drop' || busy) return
    const transfer = event.dataTransfer
    const entries = [...transfer.items].map(item=>item.webkitGetAsEntry?.()).filter(Boolean)
    if (!entries.some(e=>e.isDirectory)) return addFiles(transfer.files)
    try {
      const files = []
      for (const entry of entries) await collect(entry,files)
      addFiles(files)
    } catch { report(t.fail) }
  })
  for (const id of ['files','folder']) $(id).onchange = () => {
    addFiles($(id).files)
    $(id).value=''
  }
  $('choose').onclick = $('add').onclick = () => $('files').click()
  $('pickFolder').onclick = $('moreFolder').onclick = () => $('folder').click()
  $('sample').onclick = () => addFiles(samples.map(([name,b64])=>
    new File([Uint8Array.from(atob(b64),ch=>ch.charCodeAt(0))],name,{type:'image/jpeg'})))
  $('clear').onclick = () => {
    for (const {url} of queue) URL.revokeObjectURL(url)
    queue = []
    index = 0
    $('canvas').width = 0
    report('')
    updateQueue()
  }
  $('before').onclick = () => { before = true; refresh() }
  $('after').onclick = () => { before = false; refresh() }
  $('controls').oninput = event => {
    if (event.target.id==='resize') {
      const size = dimensions[event.target.value]
      if (size) [$('width').value,$('height').value] = size
      $('fit').value = event.target.value==='Amazon'?'contain':'cover'
    }
    if (event.target.id==='mark' && event.target.value==='logo') {
      $('size').value=22
      $('opacity').value=90
    }
    report('')
    before = false
    refresh()
  }
  $('reset').onclick = () => { report(''); before=false; reset() }

  function save(blob,name) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = name
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  }
  $('save').onclick = () => { if (output?.fits) save(output.blob,output.name) }
  $('zip').onclick = async () => {
    const s = settings()
    if (busy || !queue.length || validation(s)) return
    busy = true
    ++revision
    clearTimeout(timer)
    $('workspace').inert = true
    $('controls').disabled = $('zip').disabled = $('reset').disabled = true
    const label = $('zip').querySelector('span')
    report('')
    try {
      await rendering
      const zip = new JSZip(), filenames = names(s), skipped = []
      for (const [i,{file}] of queue.entries()) {
        label.textContent = t.wait+' '+(i+1)+' / '+queue.length
        try {
          const result = await processImage(file,s)
          if (!result.fits) throw Error(t.over)
          zip.file(filenames[i],await result.blob.arrayBuffer())
        } catch (err) {
          skipped.push(file.name+' — '+([t.over,t.bad].includes(err.message) ? err.message : t.fail))
        }
      }
      if (queue.length>skipped.length) save(await zip.generateAsync({type:'blob'}),'SnapBatch.zip')
      if (skipped.length) report(t.skipped+' ('+skipped.length+') · '+skipped.join(' / '))
    } catch { report(t.fail) }
    finally {
      busy = false
      $('workspace').inert = false
      $('controls').disabled = $('reset').disabled = false
      label.textContent = t.zip
      refresh()
    }
  }
  reset()
})()

// Model names come first so that a narrow, collapsed field can distinguish
// models on the same connection. Labels never serve as connection identifiers.
export function modelOptions(connections) {
  return (connections || []).filter(c => c.ready).flatMap(connection =>
    (connection.models || []).map(model => ({
      connection,model,label:[model,connection.name,connection.host || connection.provider].filter(Boolean).join(' · ')
    })))
}

export function modelPicker({el},options,current = options[0],title = '个人模型',onSelect) {
  const picker = el('select',null,'pa-model')
  picker.setAttribute('aria-label',title)
  options.forEach(({label},index) => {
    const option = el('option',label)
    option.value = String(index)
    picker.append(option)
  })
  if (!options.length) return picker
  picker.selectedIndex = Math.max(0,options.indexOf(current))
  picker.title = options[picker.selectedIndex].label
  picker.onchange = () => {
    const selected = options[picker.selectedIndex]
    picker.title = selected.label
    onSelect?.(selected)
  }
  return picker
}

const models = ['qwen3.8-flash','qwen4-max','qwen3.7-plus','qwen3.7-flash']
const fromPack = '@pack'
export const modelIdPattern = /^[a-zA-Z0-9._-]{1,100}$/

export function bindModelField({usePackDefault = false} = {}) {
  const select = document.getElementById('model')
  const custom = document.getElementById('custom-model')
  const listed = models.map(model => new Option(model,model))
  if (usePackDefault) listed.unshift(new Option('使用配置 ZIP 的模型',fromPack))
  select.replaceChildren(...listed,new Option('自定义模型 ID',''))

  function updateCustom() {
    const visible = select.value === ''
    custom.closest('label').hidden = !visible
    custom.required = visible
    custom.disabled = !visible
  }
  select.addEventListener('change',updateCustom)
  updateCustom()

  const selectedModel = () => select.value === fromPack ? null : select.value || custom.value.trim()
  return {
    selectedModel,
    read() {
      const model = selectedModel()
      if (model !== null && !modelIdPattern.test(model)) throw new Error('模型 ID 格式无效。')
      return model
    },
    restore(model) {
      select.value = models.includes(model) ? model : ''
      if (select.value === '') custom.value = model
      updateCustom()
    }
  }
}

import { nextRepair } from './selective.mjs'

export function filterEdits(raw, lines) {
  const text = raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')
  let rows
  try { rows = JSON.parse(text) } catch { throw Error('Expected JSON array of edits') }
  if (!Array.isArray(rows) || !rows.length || rows.length > 6) throw Error('Need 1 to 6 edits')
  const seen = new Set(), edits = [], skipped = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) throw Error('Expected [id,line]')
    let [id,line] = row
    if (typeof id === 'string' && /^[1-9][0-9]{0,5}$/.test(id)) id = Number(id)
    if (!Number.isSafeInteger(id) || id < 1 || !Object.hasOwn(lines,id) || seen.has(id)) throw Error('Unknown or duplicate ID')
    if (typeof line !== 'string' || /[\r\n\0]/.test(line)) throw Error('Invalid replacement')
    seen.add(id)
    if (lines[id] === line) skipped.push(id)
    else edits.push([id,line])
  }
  return {edits,skipped}
}

export function proposal(task, history) {
  const i = history.length
  const last = history.at(-1)
  const hint = i ? nextRepair(i,false,'selective') : ''
  const context = last ? hint+'\nLast proposal: '+last.raw.slice(0,850)+'\nExecution result: '+last.feedback : ''
  return {messages:[{role:'system',content:task.system},{role:'user',content:task.prompt+'\n'+context+
    '\nReturn ONLY a JSON array of edits [[lineID,"full replacement line"],...]. Use integer IDs shown at left. Keep original indentation, no IDs in replacement text, no code fences. Repair all affected modules. Each submission starts from the original broken snapshot.'}],
    seed:task.seed+i,temperature:i<2?0:0.45,max_tokens:320,cache_prompt:true,chat_template_kwargs:{enable_thinking:false}}
}

export async function repair(task, generate, verify) {
  const history = []
  do {
    const raw = await generate(proposal(task,history))
    if (typeof raw !== 'string') throw Error('Missing model response')
    let edits=[], skipped=[], feedback='', passed=false
    try { ({edits,skipped}=filterEdits(raw,task.lines)) }
    catch (e) { feedback = 'Patch rejected: '+e.message }
    if (edits.length) {
      const r = await verify({edits})
      if (typeof r.passed !== 'boolean' || typeof r.feedback !== 'string') throw Error('Invalid test result')
      passed = r.passed
      feedback = r.feedback.slice(0,600)
    } else if (!feedback) feedback = 'No changed lines. Supply an actual repair.'
    if (skipped.length) feedback += ' Ignored unchanged IDs: '+skipped.join(',')+'.'
    history.push({raw,edits,skipped,feedback,passed})
    if (passed) return {passed,edits,history}
  } while (nextRepair(history.length,false,'selective'))
  return {passed:false,edits:[],history}
}

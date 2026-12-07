const { expect } = require('chai')
const { Agent, api, document, db, util } = require('../lib')

// Patch responses return compressed document IDs.
function compress (id) {
  return id.replace('terminusdb:///data/', '')
}

function rawParse (res, cb) {
  let data = ''
  res.on('data', chunk => { data += chunk })
  res.on('end', () => {
    const jsonStart = data.indexOf('{')
    if (jsonStart > 0) data = data.substring(jsonStart)
    try { cb(null, JSON.parse(data)) } catch (e) { cb(null, data) }
  })
}

describe('patch', function () {
  let agent
  let ty1
  let ids
  let id1
  let id2

  before(function () {
    agent = new Agent().auth()
  })

  describe('1 database, shared', function () {
    beforeEach(async function () {
      await db.create(agent)
      ty1 = util.randomString()
      const schema = [
        {
          '@type': 'Class',
          '@id': ty1,
          name: 'xsd:string',
        },
      ]
      const instance = [
        {
          '@type': ty1,
          name: 'foo',
        },
        {
          '@type': ty1,
          name: 'bar',
        },
      ]
      await document.insert(agent, { schema })
      const response = await document.insert(agent, { instance })
      ids = response.body
      id1 = ids[0]
      id2 = ids[1]
    })

    afterEach(async function () {
      await db.delete(agent)
    })

    it('applies patch to db', async function () {
      const path = api.path.patchDb(agent)
      const patch = { '@id': id1, name: { '@op': 'SwapValue', '@before': 'foo', '@after': 'bar' } }
      const author = 'me'
      const message = 'yo'
      const res = await agent.post(path).send({ patch, author, message })
      expect(res.body).to.deep.equal([compress(id1)])
    })

    it('applies patch to db and gets a conflict', async function () {
      const path = api.path.patchDb(agent)
      const patch = { '@id': id1, name: { '@op': 'SwapValue', '@before': 'quux', '@after': 'zippo' } }
      const author = 'me'
      const message = 'yo'
      const res = await agent.post(path).send({ patch, author, message })

      // Verify request_id exists and is valid UUID format (any version)
      expect(res.body).to.have.property('api:request_id')
      expect(res.body['api:request_id']).to.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

      // Remove request_id for comparison of the rest of the structure
      const { 'api:request_id': _, ...bodyWithoutRequestId } = res.body

      expect(bodyWithoutRequestId).to.deep.equal({
        '@type': 'api:PatchResponse',
        'api:error': {
          '@type': 'api:PatchConflict',
          'api:conflicts': [
            {
              '@id': compress(id1),
              name: {
                '@expected': 'quux',
                '@found': 'foo',
                '@op': 'Conflict',
              },
            },
          ],
        },
        'api:message': 'The patch did not apply cleanly because of the attached conflicts',
        'api:status': 'api:conflict',
      })
    })

    it('applies several patches to db with final state match', async function () {
      const path = api.path.patchDb(agent)
      const patch = [{ '@id': id1, name: { '@op': 'SwapValue', '@before': 'foo', '@after': 'bar' } },
        { '@id': id2, name: { '@op': 'SwapValue', '@before': 'foo', '@after': 'bar' } }]
      const author = 'me'
      const message = 'yo'
      const res = await agent.post(path).send({ patch, author, message })
      expect(res.body).to.deep.equal([compress(id1), compress(id2)])
    })

    it('fails apply several patches to db without final state match', async function () {
      const path = api.path.patchDb(agent)
      const patch = [{ '@id': id1, name: { '@op': 'SwapValue', '@before': 'foo', '@after': 'bar' } },
        { '@id': id2, name: { '@op': 'SwapValue', '@before': 'foo', '@after': 'bar' } }]
      const author = 'me'
      const message = 'yo'
      const res = await agent.post(path).send({
        match_final_state: false,
        patch,
        author,
        message,
      })

      // Verify request_id exists and is valid UUID format (any version)
      expect(res.body).to.have.property('api:request_id')
      expect(res.body['api:request_id']).to.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

      // Remove request_id for comparison of the rest of the structure
      const { 'api:request_id': _, ...bodyWithoutRequestId } = res.body

      expect(bodyWithoutRequestId).to.deep.equal({
        '@type': 'api:PatchResponse',
        'api:error':
        {
          '@type': 'api:PatchConflict',
          'api:conflicts': [
            {
              '@id': compress(id2),
              name: { '@expected': 'foo', '@found': 'bar', '@op': 'Conflict' },
            },
          ],
        },
        'api:message': 'The patch did not apply cleanly because of the attached conflicts',
        'api:status': 'api:conflict',
      })
    })

    it('applies patch to enum value without false conflict', async function () {
      // Schema with enum type
      const enumSchema = [
        {
          '@id': 'LocalStatusType',
          '@type': 'Enum',
          '@value': ['UP_TO_DATE', 'NEVER_RAN'],
        },
        {
          '@id': 'B',
          '@key': { '@type': 'Random' },
          '@type': 'Class',
          local_status_type: 'LocalStatusType',
        },
      ]
      await document.insert(agent, { schema: enumSchema })

      // Insert instance with enum value
      const instance = [
        {
          '@type': 'B',
          local_status_type: 'UP_TO_DATE',
        },
      ]
      const response = await document.insert(agent, { instance })
      const enumId = response.body[0]

      // Apply patch to change enum value
      const path = api.path.patchDb(agent)
      const patch = {
        '@id': enumId,
        local_status_type: {
          '@op': 'SwapValue',
          '@before': 'UP_TO_DATE',
          '@after': 'NEVER_RAN',
        },
      }
      const author = 'test'
      const message = 'change enum value'
      const res = await agent.post(path).send({ patch, author, message })

      // Should succeed without conflict
      expect(res.body).to.deep.equal([compress(enumId)])
    })

    it('applies patch to decimal property without false conflict', async function () {
      // Schema with decimal type
      const decimalSchema = [
        {
          '@id': 'DecimalTest',
          '@type': 'Class',
          '@key': { '@type': 'Random' },
          weight: 'xsd:decimal',
        },
      ]
      await document.insert(agent, { schema: decimalSchema })

      // Insert instance with a decimal value
      const instance = [
        {
          '@type': 'DecimalTest',
          weight: 1.1,
        },
      ]
      const response = await document.insert(agent, { instance })
      const decimalId = response.body[0]

      // Apply patch to change decimal value using JSON numbers, reproducing the
      // reported issue where a float-rounded @before did not match the stored rational.
      const path = api.path.patchDb(agent)
      const patch = {
        '@id': decimalId,
        weight: {
          '@op': 'SwapValue',
          '@before': 1.1,
          '@after': 1.2,
        },
      }
      const author = 'test'
      const message = 'change decimal weight'
      const res = await agent.post(path).send({ patch, author, message })

      // Should succeed without conflict
      if (res.status !== 200) {
        console.log('DECIMAL PATCH FAILED - status:', res.status)
        console.log('DECIMAL PATCH FAILED - body:', res.text)
      }
      expect(res.status).to.equal(200)
      expect(res.body).to.deep.equal([compress(decimalId)])
    })

    it('applies insert and delete via patch', async function () {
      const insertPatch = [
        { '@op': 'Delete', '@delete': { '@id': id1 } },
        { '@op': 'Insert', '@insert': { '@id': `${ty1}/Inserted`, '@type': ty1, name: 'inserted' } },
      ]
      const path = api.path.patchDb(agent)
      const author = 'me'
      const message = 'insert and delete via patch'
      const res = await agent.post(path).send({ patch: insertPatch, author, message })
      expect(res.status).to.equal(200)

      const getRes1 = await agent.get(api.path.document(agent)).query({ id: id1 }).buffer(true).parse(rawParse)
      expect(getRes1.body['api:status']).to.equal('api:not_found')

      const getRes2 = await agent.get(api.path.document(agent)).query({ id: `${ty1}/Inserted` })
      expect(getRes2.status).to.equal(200)
      expect(getRes2.body.name).to.equal('inserted')
    }).timeout(10000)

    it('applies delete via string id in patch', async function () {
      const patch = [{ '@op': 'Delete', '@delete': id1 }]
      const path = api.path.patchDb(agent)
      const author = 'me'
      const message = 'delete via string id'
      const res = await agent.post(path).send({ patch, author, message })
      expect(res.status).to.equal(200)

      const getRes = await agent.get(api.path.document(agent)).query({ id: id1 }).buffer(true).parse(rawParse)
      expect(getRes.body['api:status']).to.equal('api:not_found')
    }).timeout(10000)

    it('patch with mixed insert and conflict rolls back entire transaction', async function () {
      const patch = [
        { '@op': 'Insert', '@insert': { '@id': `${ty1}/RollbackTest`, '@type': ty1, name: 'rollback' } },
        { '@op': 'Delete', '@delete': { '@id': 'Nonexistent/Document' } },
      ]
      const path = api.path.patchDb(agent)
      const author = 'me'
      const message = 'mixed conflict rollback'
      const res = await agent.post(path).send({ patch, author, message, match_final_state: false })
      expect(res.status).to.equal(409)
      expect(res.body['api:status']).to.equal('api:conflict')

      const getRes = await agent.get(api.path.document(agent)).query({ id: `${ty1}/RollbackTest` }).buffer(true).parse(rawParse)
      expect(getRes.body['api:status']).to.equal('api:not_found')
    }).timeout(10000)

    it('insert with captures creates cross-references between documents', async function () {
      const refClass = util.randomString()
      const schema = [
        {
          '@type': 'Class',
          '@id': refClass,
          name: 'xsd:string',
          friend: refClass,
        },
      ]
      await document.insert(agent, { schema })
      const path = api.path.patchDb(agent)
      const patch = [
        {
          '@op': 'Insert',
          '@insert': {
            '@type': refClass,
            '@capture': 'PersonA',
            name: 'Alice',
            friend: { '@ref': 'PersonB' },
          },
        },
        {
          '@op': 'Insert',
          '@insert': {
            '@type': refClass,
            '@capture': 'PersonB',
            name: 'Bob',
            friend: { '@ref': 'PersonA' },
          },
        },
      ]
      const res = await agent.post(path).send({ patch, author: 'me', message: 'captures insert' })
      expect(res.status).to.equal(200)

      const insertedIds = res.body
      expect(insertedIds).to.have.lengthOf(2)

      const docA = await document.get(agent, { query: { id: insertedIds[0], as_list: true } })
      const docB = await document.get(agent, { query: { id: insertedIds[1], as_list: true } })
      const aName = docA.body[0].name

      const aliceDoc = aName === 'Alice' ? docA.body[0] : docB.body[0]
      const bobDoc = aName === 'Bob' ? docA.body[0] : docB.body[0]

      expect(aliceDoc.friend).to.equal(bobDoc['@id'])
      expect(bobDoc.friend).to.equal(aliceDoc['@id'])
    }).timeout(10000)

    it('insert with unmatched capture ref fails', async function () {
      const refClass = util.randomString()
      const schema = [
        {
          '@type': 'Class',
          '@id': refClass,
          name: 'xsd:string',
          friend: refClass,
        },
      ]
      await document.insert(agent, { schema })
      const path = api.path.patchDb(agent)
      const patch = [
        {
          '@op': 'Insert',
          '@insert': {
            '@type': refClass,
            '@capture': 'PersonA',
            name: 'Alice',
            friend: { '@ref': 'Nonexistent' },
          },
        },
      ]
      const res = await agent.post(path).send({ patch, author: 'me', message: 'unmatched capture' })
      expect(res.status).to.equal(400)
    }).timeout(10000)

    it('insert with @id and @capture uses @id for document and @capture for refs', async function () {
      const refClass = util.randomString()
      const schema = [
        {
          '@type': 'Class',
          '@id': refClass,
          name: 'xsd:string',
          friend: refClass,
        },
      ]
      await document.insert(agent, { schema })
      const path = api.path.patchDb(agent)
      const patch = [
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Alice`,
            '@type': refClass,
            '@capture': 'PersonA',
            name: 'Alice',
            friend: { '@ref': 'PersonB' },
          },
        },
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Bob`,
            '@type': refClass,
            '@capture': 'PersonB',
            name: 'Bob',
            friend: { '@ref': 'PersonA' },
          },
        },
      ]
      const res = await agent.post(path).send({ patch, author: 'me', message: 'id and capture' })
      expect(res.status).to.equal(200)

      const aliceDoc = await document.get(agent, { query: { id: `${refClass}/Alice`, as_list: true } })
      const bobDoc = await document.get(agent, { query: { id: `${refClass}/Bob`, as_list: true } })
      expect(aliceDoc.body[0].name).to.equal('Alice')
      expect(aliceDoc.body[0].friend).to.equal(`${refClass}/Bob`)
      expect(bobDoc.body[0].name).to.equal('Bob')
      expect(bobDoc.body[0].friend).to.equal(`${refClass}/Alice`)
    }).timeout(10000)

    it('field-level patch with SwapValue after captures insert', async function () {
      const refClass = util.randomString()
      const schema = [
        {
          '@type': 'Class',
          '@id': refClass,
          name: 'xsd:string',
          friend: refClass,
        },
      ]
      await document.insert(agent, { schema })
      const path = api.path.patchDb(agent)

      const setupPatch = [
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Alice`,
            '@type': refClass,
            '@capture': 'PersonA',
            name: 'Alice',
            friend: { '@ref': 'PersonB' },
          },
        },
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Bob`,
            '@type': refClass,
            '@capture': 'PersonB',
            name: 'Bob',
            friend: { '@ref': 'PersonA' },
          },
        },
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Charlie`,
            '@type': refClass,
            name: 'Charlie',
            friend: { '@ref': 'PersonA' },
          },
        },
      ]
      const setupRes = await agent.post(path).send({ patch: setupPatch, author: 'me', message: 'setup with captures' })
      expect(setupRes.status).to.equal(200)

      const fieldPatch = [
        {
          '@id': `${refClass}/Charlie`,
          name: { '@op': 'SwapValue', '@before': 'Charlie', '@after': 'Charles' },
        },
      ]
      const fieldRes = await agent.post(path).send({ patch: fieldPatch, author: 'me', message: 'field patch' })
      expect(fieldRes.status).to.equal(200)

      const charlieDoc = await document.get(agent, { query: { id: `${refClass}/Charlie`, as_list: true } })
      expect(charlieDoc.body[0].name).to.equal('Charles')
    }).timeout(10000)

    it('field-level SwapValue with @ref on document reference field', async function () {
      const refClass = util.randomString()
      const schema = [
        {
          '@type': 'Class',
          '@id': refClass,
          name: 'xsd:string',
          friend: { '@type': 'Optional', '@class': refClass },
        },
      ]
      await document.insert(agent, { schema })
      const path = api.path.patchDb(agent)

      const setupPatch = [
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Charlie`,
            '@type': refClass,
            name: 'Charlie',
          },
        },
      ]
      const setupRes = await agent.post(path).send({ patch: setupPatch, author: 'me', message: 'insert Charlie' })
      expect(setupRes.status).to.equal(200)

      const patch = [
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Alice`,
            '@type': refClass,
            '@capture': 'PersonA',
            name: 'Alice',
            friend: { '@ref': 'PersonB' },
          },
        },
        {
          '@op': 'Insert',
          '@insert': {
            '@id': `${refClass}/Bob`,
            '@type': refClass,
            '@capture': 'PersonB',
            name: 'Bob',
            friend: { '@ref': 'PersonA' },
          },
        },
        {
          '@id': `${refClass}/Charlie`,
          friend: { '@op': 'SwapValue', '@before': null, '@after': { '@ref': 'PersonA' } },
        },
      ]
      const res = await agent.post(path).send({ patch, author: 'me', message: 'swap Charlie friend with ref' })
      expect(res.status).to.equal(200)

      const charlieDoc = await document.get(agent, { query: { id: `${refClass}/Charlie`, as_list: true } })
      expect(charlieDoc.body[0].friend).to.equal(`${refClass}/Alice`)
    }).timeout(10000)
  })

  describe('1 schemaless database, shared', function () {
    beforeEach(async function () {
      await db.create(agent, { schema: false })
      const response = await document.insert(agent, {
        instance: { '@id': 'item/a', name: 'alpha', n: 1 },
        raw_json: true,
      })
      ids = response.body
      id1 = ids[0]
    })

    afterEach(async function () {
      await db.delete(agent)
    })

    it('applies field patch to a raw json document', async function () {
      const path = api.path.patchDb(agent)
      const patch = { '@id': 'item/a', n: { '@op': 'SwapValue', '@before': 1, '@after': 42 } }
      const author = 'me'
      const message = 'yo'
      const res = await agent.post(path).send({ patch, author, message })
      expect(res.status).to.equal(200)
      expect(res.body).to.deep.equal(ids.map(compress))

      const getRes = await document.get(agent, { query: { id: 'item/a' } })
      expect(getRes.body.n).to.equal(42)
    })
  })

  describe('batch safety', function () {
    const strict = { match_final_state: false }
    const swap = (before, after) => ({ '@op': 'SwapValue', '@before': before, '@after': after })
    const swapList = (before, after) => ({ '@op': 'SwapList', '@before': before, '@after': after, '@rest': { '@op': 'KeepList' } })
    const line = (sku, qty) => ({ '@type': 'Line', sku, qty })
    const order = (code, fields = {}) => ({ '@type': 'Order', code, ...fields })

    before(async function () {
      await db.create(agent)
      await document.insert(agent, {
        schema: [
          { '@type': 'Class', '@id': 'Geo', '@subdocument': [], '@key': { '@type': 'Random' }, lat: 'xsd:integer' },
          { '@type': 'Class', '@id': 'Address', '@subdocument': [], '@key': { '@type': 'Random' }, street: 'xsd:string', geo: { '@type': 'Optional', '@class': 'Geo' } },
          { '@type': 'Class', '@id': 'Line', '@subdocument': [], '@key': { '@type': 'Lexical', '@fields': ['sku'] }, sku: 'xsd:string', qty: 'xsd:integer' },
          {
            '@type': 'Class',
            '@id': 'Order',
            '@key': { '@type': 'Lexical', '@fields': ['code'] },
            code: 'xsd:string',
            status: { '@type': 'Optional', '@class': 'xsd:string' },
            note: { '@type': 'Optional', '@class': 'xsd:string' },
            address: { '@type': 'Optional', '@class': 'Address' },
            tags: { '@type': 'Set', '@class': 'xsd:string' },
            steps: { '@type': 'List', '@class': 'xsd:string' },
            slots: { '@type': 'Array', '@class': 'xsd:string' },
            lines: { '@type': 'Set', '@class': 'Line' },
          },
        ],
      })
    })

    after(async function () {
      await db.delete(agent)
    })

    async function insertOrder (fields) {
      const code = util.randomString()
      const r = await document.insert(agent, { instance: order(code, fields) })
      return { code, id: `Order/${code}`, version: r.header['terminusdb-data-version'] }
    }

    async function read (id) {
      return (await document.get(agent, { query: { id } })).body
    }

    function send (patch, options = {}, headers = {}) {
      return agent.post(api.path.patchDb(agent)).set(headers).send({ patch, author: 'me', message: 'batch', ...options })
    }

    function expectConflict (r) {
      expect(r.status).to.equal(409)
      expect(r.body['api:error']['@type']).to.equal('api:PatchConflict')
      return r.body['api:error']['api:conflicts']
    }

    function expectFailure (r, type) {
      expect(r.status).to.equal(400)
      expect(r.body['api:error']['@type']).to.equal(type)
    }

    it('rejects a delete whose expected document is stale', async function () {
      const { code, id } = await insertOrder({ status: 'open' })
      const r = await send([{ '@op': 'Delete', '@delete': { '@id': id, ...order(code, { status: 'old' }) } }])
      expect(expectConflict(r)).to.deep.equal([{ '@op': 'DeleteEditConflict', '@id': id, '@deleted_by': 'theirs' }])
      expect((await read(id)).status).to.equal('open')
    })

    it('deletes when the expected document matches, ignoring Set order and Random ids', async function () {
      const fields = { tags: ['a', 'b'], lines: [line('A', 1), line('B', 2)], address: { '@type': 'Address', street: 's', geo: { '@type': 'Geo', lat: 1 } } }
      const { code, id } = await insertOrder(fields)
      const expected = { ...fields, tags: ['b', 'a'], lines: [line('B', 2), line('A', 1)] }
      const r = await send([{ '@op': 'Delete', '@delete': { '@id': id, ...order(code, expected) } }], strict)
      expect(r.status).to.equal(200)
      expect(r.body).to.deep.equal([id])
    })

    it('rejects a second entry for the same document', async function () {
      const { code, id } = await insertOrder({ status: 'open' })
      const update = { '@id': id, status: swap('open', 'done') }
      const remove = { '@op': 'Delete', '@delete': id }
      const insert = { '@op': 'Insert', '@insert': { '@id': id, ...order(code) } }
      const expanded = { '@id': `terminusdb:///data/${id}`, note: swap(null, 'n') }
      for (const patch of [[update, remove], [remove, insert], [insert, update], [update, expanded]]) {
        expectFailure(await send(patch), 'api:SameDocumentIdsMutatedInOneTransaction')
      }
      expect((await read(id)).status).to.equal('open')
    })

    it('rejects an edit inside an absent subdocument', async function () {
      const { id } = await insertOrder()
      expectConflict(await send([{ '@id': id, address: { street: swap('a', 'b') } }]))
    })

    it('checks plain values as guards in both match_final_state modes', async function () {
      const { id } = await insertOrder({ status: 'open' })
      for (const options of [{}, strict]) {
        expectConflict(await send([{ '@id': id, status: 'closed', note: swap(null, 'n') }], options))
      }
      const r = await send([{ '@id': id, status: 'open', note: swap(null, 'n') }])
      expect(r.status).to.equal(200)
      expect((await read(id)).note).to.equal('n')
    })

    it('rejects operations that can not be applied', async function () {
      const { id } = await insertOrder({ status: 'open', lines: [line('A', 1)] })
      const invalid = [
        { status: { '@op': 'Bogus', '@after': 'x' } },
        { status: { '@op': 'SwapValue', '@after': 'x' } },
        { tags: { '@op': 'SwapList', '@before': null, '@after': ['x'], '@rest': { '@op': 'KeepList' } } },
        { lines: [{ '@op': 'Insert', '@insert': line('B', 2) }] },
      ]
      for (const fields of invalid) {
        expectFailure(await send([{ '@id': id, ...fields }]), 'api:InvalidPatchOperation')
      }
      expectFailure(await send([{ status: swap('open', 'done') }]), 'api:NoIdInPatch')
      expectFailure(await send(['nonsense']), 'api:InvalidPatchOperation')
    })

    it('honours the data version header', async function () {
      const { id, version } = await insertOrder({ status: 'open' })
      const r1 = await send([{ '@id': id, status: swap('open', 'a') }], strict, { 'TerminusDB-Data-Version': version })
      expect(r1.status).to.equal(200)
      const next = r1.header['terminusdb-data-version']
      expect(next).to.match(/^branch:/).and.not.equal(version)
      expectFailure(await send([{ '@id': id, status: swap('a', 'b') }], strict, { 'TerminusDB-Data-Version': version }), 'api:DataVersionMismatch')
      const r2 = await send([{ '@id': id, status: swap('a', 'b') }], strict, { 'TerminusDB-Data-Version': next })
      expect(r2.status).to.equal(200)
    })

    it('reports an update of a missing document and commits nothing', async function () {
      const { id } = await insertOrder({ status: 'open' })
      const r = await send([{ '@id': id, status: swap('open', 'done') }, { '@id': 'Order/missing', status: swap('a', 'b') }])
      expect(expectConflict(r)).to.deep.equal([{ '@op': 'DeleteEditConflict', '@id': 'Order/missing', '@deleted_by': 'ours' }])
      expect((await read(id)).status).to.equal('open')
    })

    it('inserts a document whose key generates the id', async function () {
      const code = util.randomString()
      const r = await send([{ '@op': 'Insert', '@insert': order(code) }])
      expect(r.status).to.equal(200)
      expect(r.body).to.deep.equal([`Order/${code}`])
    })

    it('changes an integer inside nested Random-keyed subdocuments', async function () {
      const { id } = await insertOrder({ address: { '@type': 'Address', street: 's', geo: { '@type': 'Geo', lat: 1 } } })
      const r = await send([{ '@id': id, address: { geo: { lat: swap(1, 2) } } }], strict)
      expect(r.status).to.equal(200)
      const stored = await read(id)
      expect(stored.address.geo.lat).to.equal(2)
      stored.address.geo.lat = 3
      await document.replace(agent, { instance: stored })
      expect((await read(id)).address.geo.lat).to.equal(3)
    })

    it('replaces and removes a whole subdocument by value', async function () {
      const address = { '@type': 'Address', street: 's', geo: { '@type': 'Geo', lat: 1 } }
      const { id } = await insertOrder({ address })
      expectConflict(await send([{ '@id': id, address: swap({ ...address, street: 'stale' }, null) }], strict))
      const r1 = await send([{ '@id': id, address: swap(address, { ...address, street: 't' }) }], strict)
      expect(r1.status).to.equal(200)
      const stored = (await read(id)).address
      expect(stored.street).to.equal('t')
      const r2 = await send([{ '@id': id, address: swap(stored, null) }], strict)
      expect(r2.status).to.equal(200)
      expect(await read(id)).to.not.have.property('address')
    })

    for (const field of ['tags', 'steps', 'slots']) {
      it(`removes from and adds to ${field} with the old value checked`, async function () {
        const { id } = await insertOrder({ [field]: ['a', 'b'] })
        expectConflict(await send([{ '@id': id, [field]: swapList(['stale'], []) }]))
        expectConflict(await send([{ '@id': id, [field]: swapList(['a', 'b', 'c'], []) }]))
        expect((await send([{ '@id': id, [field]: swapList(['a'], []) }])).status).to.equal(200)
        expect((await read(id))[field]).to.deep.equal(['b'])

        const empty = await insertOrder()
        expect((await send([{ '@id': empty.id, [field]: swapList([], ['x']) }])).status).to.equal(200)
        expect((await read(empty.id))[field]).to.deep.equal(['x'])
      })
    }

    it('edits one Set subdocument by @id and removes another by value', async function () {
      const { id } = await insertOrder({ lines: [line('A', 1), line('B', 2)] })
      const r1 = await send([{ '@id': id, lines: [{ '@id': `${id}/lines/Line/B`, qty: swap(2, 9) }] }], strict)
      expect(r1.status).to.equal(200)
      const lines = (await read(id)).lines
      expect(Object.fromEntries(lines.map((l) => [l.sku, l.qty]))).to.deep.equal({ A: 1, B: 9 })
      const r2 = await send([{ '@id': id, lines: swapList([lines[0]], []) }], strict)
      expect(r2.status).to.equal(200)
      expect((await read(id)).lines).to.deep.equal([lines[1]])
    })
  })
})

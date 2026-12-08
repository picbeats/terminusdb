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
            codes: { '@type': 'Cardinality', '@class': 'xsd:string', '@min_cardinality': 0, '@max_cardinality': 2 },
            places: { '@type': 'Set', '@class': 'Geo' },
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

    describe('PatchSet', function () {
      const patchSet = (fields) => ({ '@op': 'PatchSet', ...fields })
      const quantities = async (id) => Object.fromEntries(((await read(id)).lines || []).map((l) => [l.sku, l.qty]))

      it('adds and removes scalar members without depending on order', async function () {
        const { code, id } = await insertOrder({ tags: ['b', 'd'] })
        await document.replace(agent, { instance: order(code, { tags: ['a', 'b', 'd'] }) })
        const r = await send([{ '@id': id, tags: patchSet({ '@delete': ['b'], '@insert': ['e'] }) }], strict)
        expect(r.status).to.equal(200)
        expect((await read(id)).tags).to.have.members(['a', 'd', 'e'])
      })

      it('patches, deletes and inserts subdocuments in one operation', async function () {
        const { id } = await insertOrder({ lines: [line('A', 1), line('B', 5), line('D', 4)] })
        const r = await send([{
          '@id': id,
          lines: patchSet({
            '@patch': [{ '@id': `${id}/lines/Line/A`, qty: swap(1, 2) }],
            '@delete': [line('B', 5)],
            '@insert': [line('C', 3)],
          }),
        }], strict)
        expect(r.status).to.equal(200)
        expect(await quantities(id)).to.deep.equal({ A: 2, C: 3, D: 4 })
      })

      it('reports every stale member and changes nothing', async function () {
        const { id } = await insertOrder({ tags: ['a'], lines: [line('A', 1), line('B', 5)] })
        const r = await send([{
          '@id': id,
          tags: patchSet({ '@delete': ['missing'], '@insert': ['a'] }),
          lines: patchSet({
            '@patch': [{ '@id': `${id}/lines/Line/A`, qty: swap(9, 2) }],
            '@delete': [line('B', 6)],
          }),
        }], strict)
        const [conflict] = expectConflict(r)
        expect(conflict.tags).to.have.all.keys('@op', '@delete', '@insert')
        expect(conflict.lines).to.have.all.keys('@op', '@patch', '@delete')
        expect(await quantities(id)).to.deep.equal({ A: 1, B: 5 })
      })

      it('can be repeated with match_final_state', async function () {
        const { id } = await insertOrder({ tags: ['a'], lines: [line('A', 1)] })
        const lineId = `${id}/lines/Line/A`
        const patch = [{
          '@id': id,
          tags: patchSet({ '@delete': ['a'], '@insert': ['b'] }),
          lines: patchSet({ '@delete': [{ '@id': lineId, ...line('A', 1) }], '@insert': [line('B', 2)] }),
        }]
        expect((await send(patch)).status).to.equal(200)
        expect((await send(patch)).status).to.equal(200)
        expect((await read(id)).tags).to.deep.equal(['b'])
        expect(await quantities(id)).to.deep.equal({ B: 2 })
      })

      it('does not mistake an edited member for a deleted one', async function () {
        const { id } = await insertOrder({ lines: [line('A', 2)] })
        expectConflict(await send([{ '@id': id, lines: patchSet({ '@delete': [line('A', 1)] }) }]))
        expectConflict(await send([{ '@id': id, lines: patchSet({ '@delete': [{ '@id': `${id}/lines/Line/A`, ...line('A', 1) }] }) }]))
      })

      it('deletes a member by @id without a content check', async function () {
        const { id } = await insertOrder({ lines: [line('A', 1), line('B', 2)] })
        const deletes = [`${id}/lines/Line/A`, { '@id': `${id}/lines/Line/B` }]
        expect((await send([{ '@id': id, lines: patchSet({ '@delete': deletes }) }], strict)).status).to.equal(200)
        expect(await quantities(id)).to.deep.equal({})
      })

      it('rejects an insert whose key belongs to another member', async function () {
        const { id } = await insertOrder({ lines: [line('A', 1)] })
        const r = await send([{ '@id': id, lines: patchSet({ '@insert': [line('A', 2)] }) }])
        expect(r.status).to.equal(400)
        expect(await quantities(id)).to.deep.equal({ A: 1 })
      })

      it('adds to an absent Set', async function () {
        const { id } = await insertOrder()
        expect((await send([{ '@id': id, lines: patchSet({ '@insert': [line('A', 1)] }) }], strict)).status).to.equal(200)
        expect(await quantities(id)).to.deep.equal({ A: 1 })
      })

      it('changes a Cardinality field within its bounds', async function () {
        const { id } = await insertOrder({ codes: ['a', 'b'] })
        expect((await send([{ '@id': id, codes: patchSet({ '@delete': ['a'], '@insert': ['c'] }) }], strict)).status).to.equal(200)
        expect((await read(id)).codes).to.have.members(['b', 'c'])
        expect((await send([{ '@id': id, codes: patchSet({ '@insert': ['d'] }) }], strict)).status).to.equal(400)
      })

      it('keeps the ids of untouched Random-keyed members', async function () {
        const geo = (lat) => ({ '@type': 'Geo', lat })
        const { id } = await insertOrder({ places: [geo(1), geo(2), geo(3)] })
        const places = (await read(id)).places
        const at = (lat) => places.find((p) => p.lat === lat)
        const r = await send([{
          '@id': id,
          places: patchSet({ '@patch': [{ '@id': at(1)['@id'], lat: swap(1, 10) }], '@delete': [geo(2)], '@insert': [geo(4)] }),
        }], strict)
        expect(r.status).to.equal(200)
        const after = (await read(id)).places
        expect(after.map((p) => p.lat)).to.have.members([10, 3, 4])
        expect(after.find((p) => p.lat === 10)['@id']).to.equal(at(1)['@id'])
        expect(after.find((p) => p.lat === 3)['@id']).to.equal(at(3)['@id'])
      })

      it('rejects ordered fields and malformed operations', async function () {
        const { id } = await insertOrder({ tags: ['a'], steps: ['a'], slots: ['a'], status: 'open' })
        const insert = patchSet({ '@insert': ['b'] })
        const invalid = [
          { steps: insert },
          { slots: insert },
          { status: insert },
          { tags: patchSet({}) },
          { tags: patchSet({ '@insert': 'b' }) },
          { tags: patchSet({ '@remove': ['a'] }) },
          { lines: patchSet({ '@patch': [{ qty: swap(1, 2) }] }) },
        ]
        for (const fields of invalid) {
          expectFailure(await send([{ '@id': id, ...fields }]), 'api:InvalidPatchOperation')
        }
      })

      it('round-trips a diff that opts in to PatchSet', async function () {
        const original = { tags: ['a', 'b'], lines: [line('A', 1), line('B', 2), line('D', 4)] }
        const { code, id, version } = await insertOrder(original)
        const changed = { tags: ['b', 'c'], lines: [line('A', 7), line('D', 4), line('C', 3)] }
        const r1 = await document.replace(agent, { instance: order(code, changed) })
        const versions = { before_data_version: version, after_data_version: r1.header['terminusdb-data-version'] }

        const plain = await agent.post(api.path.versionDiff(agent)).send(versions)
        expect(JSON.stringify(plain.body)).to.not.include('PatchSet')

        const diff = await agent.post(api.path.versionDiff(agent)).send({ ...versions, patch_set: true })
        expect(diff.status).to.equal(200)
        expect(diff.body).to.have.lengthOf(1)
        expect(diff.body[0].tags).to.deep.equal({ '@op': 'PatchSet', '@delete': ['a'], '@insert': ['c'] })
        expect(diff.body[0].lines['@patch']).to.deep.equal([{ '@id': `${id}/lines/Line/A`, qty: swap(1, 7) }])

        await document.replace(agent, { instance: order(code, { ...original, tags: ['0', ...original.tags] }) })
        expect((await send(diff.body, strict)).status).to.equal(200)
        expect((await read(id)).tags).to.have.members(['0', 'b', 'c'])
        expect(await quantities(id)).to.deep.equal({ A: 7, C: 3, D: 4 })
      })
    })

    describe('moving subdocuments', function () {
      // Documents that share a ValueHash node each add their own Random child to it.
      const hasPlace = (type) => type !== 'MovedValueHash'
      const element = (type, name) => ({ '@type': type, name, ...(hasPlace(type) && { place: { '@type': 'Geo', lat: 1 } }) })
      const keys = {
        MovedRandom: { '@type': 'Random' },
        MovedUuid: { '@type': 'UuidV7' },
        MovedLexical: { '@type': 'Lexical', '@fields': ['name'] },
        MovedHash: { '@type': 'Hash', '@fields': ['name'] },
        MovedValueHash: { '@type': 'ValueHash' },
      }
      const holder = (collection, type) => `${collection}Of${type}`
      const names = (elements) => elements.map((e) => e.name)
      const byName = (elements, name) => elements.find((e) => e.name === name)

      before(async function () {
        const schema = Object.entries(keys).map(([type, key]) => (
          { '@type': 'Class', '@id': type, '@subdocument': [], '@key': key, name: 'xsd:string', place: { '@type': 'Optional', '@class': 'Geo' } }))
        for (const type of Object.keys(keys)) {
          for (const collection of ['List', 'Array', 'Set']) {
            schema.push({ '@type': 'Class', '@id': holder(collection, type), elements: { '@type': collection, '@class': type } })
          }
        }
        await document.insert(agent, { schema })
      })

      async function insertHolder (collection, type, elements) {
        const id = `${holder(collection, type)}/${util.randomString()}`
        const r = await document.insert(agent, { instance: { '@id': id, '@type': holder(collection, type), elements: elements.map((n) => element(type, n)) } })
        return { id, version: r.header['terminusdb-data-version'], elements: (await read(id)).elements }
      }

      for (const type of Object.keys(keys)) {
        for (const collection of ['List', 'Array']) {
          it(`removes, inserts and moves ${type} elements of a ${collection}`, async function () {
            const { id, elements } = await insertHolder(collection, type, ['a', 'b', 'c'])
            expect((await send([{ '@id': id, elements: swapList([elements[0]], []) }], strict)).status).to.equal(200)
            let stored = (await read(id)).elements
            expect(names(stored)).to.deep.equal(['b', 'c'])
            if (type === 'MovedRandom' || type === 'MovedUuid') {
              expect(stored).to.deep.equal(elements.slice(1))
            }

            expect((await send([{ '@id': id, elements: swapList([], [element(type, 'x')]) }], strict)).status).to.equal(200)
            stored = (await read(id)).elements
            expect(names(stored)).to.deep.equal(['x', 'b', 'c'])

            const moved = [stored[2], stored[0], stored[1]]
            expect((await send([{ '@id': id, elements: swapList(stored, moved) }], strict)).status).to.equal(200)
            stored = (await read(id)).elements
            expect(names(stored)).to.deep.equal(['c', 'x', 'b'])
            expect(new Set(stored.map((e) => e['@id'])).size).to.equal(3)
            if (hasPlace(type)) expect(stored.map((e) => e.place.lat)).to.deep.equal([1, 1, 1])
          })

          it(`replays the diff of removed and added ${type} elements of a ${collection}`, async function () {
            const { id, version } = await insertHolder(collection, type, ['a', 'b', 'c'])
            const instance = (elements) => ({ '@id': id, '@type': holder(collection, type), elements: elements.map((n) => element(type, n)) })
            const r = await document.replace(agent, { instance: instance(['b', 'c', 'd']) })
            const diff = await agent.post(api.path.versionDiff(agent)).send({ before_data_version: version, after_data_version: r.header['terminusdb-data-version'] })
            const copy = await insertHolder(collection, type, ['a', 'b', 'c'])
            const guardedByContent = JSON.parse(JSON.stringify(diff.body[0], (key, value) => key === '@id' ? undefined : value))
            const replay = await send([{ ...guardedByContent, '@id': copy.id }], strict)
            expect(replay.status).to.equal(200)
            expect(names((await read(copy.id)).elements)).to.deep.equal(['b', 'c', 'd'])
          })
        }

        it(`edits ${type} members of a Set, including key fields`, async function () {
          const { id, elements } = await insertHolder('Set', type, ['a', 'b'])
          const a = byName(elements, 'a')
          const r = await send([{ '@id': id, elements: [{ '@id': a['@id'], name: swap('a', 'z'), ...(hasPlace(type) && { place: { lat: swap(1, 2) } }) }] }], strict)
          expect(r.status).to.equal(200)
          const stored = (await read(id)).elements
          expect(names(stored)).to.have.members(['z', 'b'])
          if (hasPlace(type)) expect(byName(stored, 'z').place.lat).to.equal(2)
          expect(byName(stored, 'b')).to.deep.equal(byName(elements, 'b'))
        })
      }

      it('accepts a moved Random element in a full replacement and rejects a foreign one', async function () {
        const { id, elements } = await insertHolder('List', 'MovedRandom', ['a', 'b'])
        const other = await insertHolder('List', 'MovedRandom', ['c'])
        const instance = (list) => ({ '@id': id, '@type': holder('List', 'MovedRandom'), elements: list })
        await document.replace(agent, { instance: instance([elements[1], elements[0]]) })
        expect((await read(id)).elements).to.deep.equal([elements[1], elements[0]])
        const r = await document.replace(agent, { instance: instance([other.elements[0]]) }).unverified()
        expect(r.status).to.equal(400)
      })
    })
  })
})

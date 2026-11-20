import { describe, it, expect, afterAll } from 'vitest'
import request from 'supertest'
import { app } from '../../src/app.js'
import { pool } from '../../src/db/pool.js'

const email = `vitest_${Math.random().toString(36).slice(2, 8)}@test.local`
const password = 'Passw0rd!2024'
let token

afterAll(async () => {
  await pool.query('DELETE FROM users WHERE lower(email) = lower($1)', [email])
  await pool.end()
})

describe('HTTP 基座', () => {
  it('存活探针返回 200', async () => {
    const res = await request(app).get('/health/live')
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('alive')
  })

  it('就绪探针会检查数据库', async () => {
    const res = await request(app).get('/health/ready')
    expect(res.status).toBe(200)
    expect(res.body.checks.map((c) => c.name)).toContain('postgres')
  })

  it('未知路由返回统一错误结构', async () => {
    const res = await request(app).get('/api/does-not-exist')
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('NOT_FOUND')
    expect(res.body.error.requestId).toBeTruthy()
    expect(res.headers['x-request-id']).toBe(res.body.error.requestId)
  })
})

describe('认证与鉴权', () => {
  it('未登录访问业务接口返回 401', async () => {
    const res = await request(app).get('/api/chat/conversations')
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('UNAUTHORIZED')
  })

  it('注册、登录、获取当前用户', async () => {
    const registered = await request(app)
      .post('/api/auth/register')
      .send({ email, password })
    expect(registered.status).toBe(201)
    token = registered.body.token
    expect(token).toBeTruthy()

    const me = await request(app)
      .get('/api/auth/me')
      .set('authorization', `Bearer ${token}`)
    expect(me.status).toBe(200)
    expect(me.body.user.email).toBe(email)
  })

  it('密码错误返回 401 且不泄漏原因', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'wrong-password' })
    expect(res.status).toBe(401)
    expect(res.body.error.message).toBe('邮箱或密码错误')
  })

  it('越权访问他人会话返回 404', async () => {
    const created = await request(app)
      .post('/api/chat/conversations')
      .set('authorization', `Bearer ${token}`)
      .send({ title: 'vitest 会话' })
    expect(created.status).toBe(201)

    const conversationId = created.body.conversation.id

    // 用另一个随机 uuid 模拟「别人的会话」
    const res = await request(app)
      .get('/api/chat/conversations/00000000-0000-0000-0000-000000000000/messages')
      .set('authorization', `Bearer ${token}`)
    expect(res.status).toBe(404)

    // 自己的可以读
    const own = await request(app)
      .get(`/api/chat/conversations/${conversationId}/messages`)
      .set('authorization', `Bearer ${token}`)
    expect(own.status).toBe(200)
  })
})

const { Pool } = require("pg");

let pool = null;

function getPool() {
    if (!process.env.DATABASE_URL) {
        throw new Error("DATABASE_URL no está configurada");
    }

    if (!pool) {
        pool = new Pool({
            connectionString: process.env.DATABASE_URL,
            max: 5,
            idleTimeoutMillis: 10000,
            connectionTimeoutMillis: 5000
        });

        pool.on("error", function (error) {
            console.error("[db] Error inesperado en PostgreSQL: " + error.message);
        });
    }

    return pool;
}

function query(text, params) {
    return getPool().query(text, params);
}

async function withTransaction(task) {
    const client = await getPool().connect();

    try {
        await client.query("BEGIN");
        const result = await task(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackError) {
            console.error("[db] Error al revertir transacción: " + rollbackError.message);
        }
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { query, withTransaction };

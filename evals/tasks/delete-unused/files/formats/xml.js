export default (rows) => `<rows>${rows.map((r) => `<r>${r}</r>`).join('')}</rows>`;

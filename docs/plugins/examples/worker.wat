(module
  (memory (export "memory") 2)
  (data (i32.const 65536) "{\22increment\22:\22deliveries\22,\22message\22:\22已完成一次调用\22}")
  ;; High 32 bits = pointer 65536, low 32 bits = 60 UTF-8 bytes.
  (func (export "handle") (param i32 i32) (result i64) i64.const 281474976710716)
)

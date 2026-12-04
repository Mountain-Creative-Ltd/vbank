import writeExcelFile from 'write-excel-file/node'

const columns = [
  ['Customer ID',16], ['Cardholder',25], ['Profile',23], ['Testing purpose',52], ['Default status',25],
  ['Card ID',13], ['Card type',24], ['Network',15], ['Test card number',25], ['Expiry',11],
  ['CVV (test only)',19], ['Card currency',18], ['MTN number',18], ['Airtel number',18], ['Supported payment currencies',45]
]

export function testCustomersWorkbook(customers, cards, currencies) {
  const cardsByCustomer = new Map(cards.map(card => [card.customer_id,card]))
  const paymentCurrencies = currencies.join(', ')
  const data = customers.map((customer,index) => {
    const card = cardsByCustomer.get(customer.id)
    return [
      customer.id,card?.cardholder,customer.profile,customer.purpose,customer.state,
      card?.id,card?.card_type,customer.card_network,customer.virtual_card_number,card?.expiry,card?.cvv,
      card?.currency,customer.mtn_number,customer.airtel_number,paymentCurrencies
    ].map(value => ({ value:value ?? '',type:String,format:'@',height:17,
      backgroundColor:index % 2 ? '#F0F5FC' : '#FFFFFF' }))
  })
  const rows = [
    [null],
    [{ value:'VBank test customers',columnSpan:2,fontSize:14,fontWeight:'bold',textColor:'#101C3A',height:23 },null],
    [{ value:'Fictional data for VBank sandbox testing only.',columnSpan:4,height:18 },null,null,null],
    columns.map(([value]) => ({ value,fontWeight:'bold',textColor:'#FFFFFF',backgroundColor:'#12366D',height:21 })),
    ...data
  ]
  return writeExcelFile(rows,{
    sheet:'Test customers',columns:columns.map(([,width]) => ({ width })),
    stickyRowsCount:4,stickyColumnsCount:2,showGridLines:false
  },{ fontFamily:'Helvetica Neue',fontSize:10 }).toBuffer()
}
